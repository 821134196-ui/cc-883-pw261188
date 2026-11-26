/* 自动生成，请勿手改。来源：src/core.js + src/scenarios.js。重新生成：npm run build */
(function () {
  var __coreModule = { exports: {} };
  (function (module, exports) {
    'use strict';

    /**
     * 网关转发表安全切换 —— 纯逻辑核心（无第三方依赖，可在 Node / 测试中直接 require）。
     *
     * 核心概念：
     *  - 每个网关有 old / new 两张转发表（CIDR 最长前缀匹配）。
     *  - 顺序切换：任一时刻每台网关要么全用旧表，要么全用新表（位掩码状态）。
     *  - 安全状态：从所有指定入口网关、对每个受监测目的地址，转发结果必须是
     *    “到达 EDGE（交付）”，不能出现环路（重复经过网关）或黑洞（无匹配路由 / 未知下一跳）。
     *  - 若位掩码格上不存在 0 -> allOnes 的单调安全路径，则“仅靠顺序”无解，
     *    需要双版本转发（dual：两张表同时常驻，报文带版本标记选表）。
     *  - 双表内存 = 各网关 old.sizeMB + new.sizeMB 之和；同时检查每台网关自身容量
     *    与全局双表内存上限，任一不满足即明确拒绝。
     */

    class ScenarioError extends Error {
      constructor(message) {
        super(message);
        this.name = 'ScenarioError';
      }
    }

    /* ----------------------------- IP / CIDR ----------------------------- */

    function ipToInt(ip) {
      if (typeof ip !== 'string') throw new ScenarioError(`非法 IP: ${String(ip)}`);
      const m = ip.trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
      if (!m) throw new ScenarioError(`非法 IPv4 地址: ${ip}`);
      const parts = m.slice(1).map(Number);
      if (parts.some((x) => x > 255)) throw new ScenarioError(`非法 IPv4 地址: ${ip}`);
      return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
    }

    function prefixToMatcher(prefix) {
      let p = String(prefix).trim();
      if (p === 'default') p = '0.0.0.0/0';
      const [addrPart, lenPart] = p.split('/');
      const len = lenPart === undefined ? 32 : Number(lenPart);
      if (!Number.isInteger(len) || len < 0 || len > 32) {
        throw new ScenarioError(`非法前缀长度: ${prefix}`);
      }
      const addr = ipToInt(addrPart);
      const mask = len === 0 ? 0 : (0xffffffff << (32 - len)) >>> 0;
      return { prefix: p, len, net: (addr & mask) >>> 0, mask };
    }

    function ipInPrefix(ipInt, matcher) {
      return ((ipInt & matcher.mask) >>> 0) === matcher.net;
    }

    /** 最长前缀匹配；返回命中的规则（附带 match 信息），无命中返回 null。 */
    function lpm(table, ip) {
      if (!table || !table._compiled) throw new ScenarioError('转发表格式不正确（未编译）');
      let best = null;
      for (const entry of table._compiled) {
        if (entry.len >= (best ? best.len : -1) && ipInPrefix(ip, entry.matcher)) {
          if (!best || entry.len > best.len) best = entry;
        }
      }
      return best
        ? { prefix: best.prefix, next: best.next, egress: best.egress || null, rule: best.rule }
        : null;
    }

    function compileTable(rawTable, gatewayId, version) {
      const rules = (rawTable && rawTable.rules) || [];
      if (!Array.isArray(rules)) throw new ScenarioError(`${gatewayId}.${version}.rules 必须是数组`);
      const compiled = rules.map((r, idx) => {
        if (!r || typeof r.prefix !== 'string') {
          throw new ScenarioError(`${gatewayId}.${version}.rules[${idx}] 缺少 prefix`);
        }
        if (r.next === undefined && r.egress === undefined && r.to === undefined) {
          throw new ScenarioError(`${gatewayId}.${version}.rules[${idx}] 缺少 next/to/egress`);
        }
        const matcher = prefixToMatcher(r.prefix);
        return {
          idx,
          prefix: matcher.prefix,
          len: matcher.len,
          matcher,
          next: r.next !== undefined ? r.next : r.to,
          egress: r.egress || (r.next === 'EDGE' ? r.out || '直连出口' : null),
          rule: r,
        };
      });
      const sizeMB =
        Number(rawTable && rawTable.sizeMB) > 0
          ? Number(rawTable.sizeMB)
          : Math.max(1, rules.length * 4);
      return { rules, _compiled: compiled, sizeMB };
    }

    function compileScenario(input) {
      if (!input || typeof input !== 'object') throw new ScenarioError('场景必须是 JSON 对象');
      const gatewaysRaw = input.gateways;
      if (!Array.isArray(gatewaysRaw) || gatewaysRaw.length === 0) {
        throw new ScenarioError('场景至少需要 1 台网关（gateways）');
      }
      if (gatewaysRaw.length > 20) throw new ScenarioError('为保证穷举判定性能，网关数量请控制在 20 台以内');

      const ids = [];
      const byId = new Map();
      const gateways = gatewaysRaw.map((g, i) => {
        if (!g || typeof g.id !== 'string' || !g.id) {
          throw new ScenarioError(`gateways[${i}] 缺少非空字符串 id`);
        }
        if (byId.has(g.id)) throw new ScenarioError(`网关 id 重复: ${g.id}`);
        ids.push(g.id);
        const oldT = compileTable(g.old, g.id, 'old');
        const newT = compileTable(g.new, g.id, 'new');
        const gw = {
          id: g.id,
          name: g.name || g.id,
          x: Number(g.x) || 0,
          y: Number(g.y) || 0,
          ingress: g.ingress !== undefined ? !!g.ingress : true,
          memoryMB: Number(g.memoryMB) > 0 ? Number(g.memoryMB) : 256,
          note: g.note || '',
          old: oldT,
          new: newT,
        };
        byId.set(g.id, gw);
        return gw;
      });

      // 校验下一跳引用
      for (const g of gateways) {
        for (const ver of ['old', 'new']) {
          for (const e of g[ver]._compiled) {
            if (e.next === 'EDGE' || e.next === null || e.next === undefined) continue;
            if (!byId.has(e.next)) {
              throw new ScenarioError(
                `网关 ${g.id} 的${ver === 'old' ? '旧' : '新'}表前缀 ${e.prefix} 指向未知下一跳: ${e.next}`,
              );
            }
          }
        }
      }

      let destinations = Array.isArray(input.destinations) ? input.destinations : [];
      destinations = destinations.map((d, i) => {
        if (typeof d === 'string') return { ip: d, label: d };
        if (!d || !d.ip) throw new ScenarioError(`destinations[${i}] 缺少 ip`);
        ipToInt(d.ip);
        return { ip: d.ip, label: d.label || d.ip };
      });
      if (destinations.length === 0) {
        throw new ScenarioError('场景至少需要 1 个受监测目的地址（destinations）');
      }

      const ingresses = gateways.filter((g) => g.ingress).map((g) => g.id);
      if (ingresses.length === 0) throw new ScenarioError('至少需要 1 个入口网关（ingress: true）');

      return {
        id: input.id || 'custom',
        name: input.name || '自定义场景',
        description: input.description || '',
        memoryLimitMB: Number(input.memoryLimitMB) > 0 ? Number(input.memoryLimitMB) : 1024,
        dualOverheadMB: Number(input.dualOverheadMB) >= 0 ? Number(input.dualOverheadMB) : 0,
        links: Array.isArray(input.links) ? input.links : [],
        ids,
        byId,
        gateways,
        destinations,
        ingresses,
      };
    }

    /* ----------------------------- 逐跳转发行走 ----------------------------- */

    /**
     * 通用路径行走。pick(gwId) 返回 { table: compiledTable, mode, tableHit }
     *  - mode: 'old' | 'new' | 'dual'  该网关当前运行形态
     *  - tableHit: 'old' | 'new'       本报文实际命中的是哪张表
     */
    function walkPath(cs, pick, startId, dstIp, opts = {}) {
      const dstInt = ipToInt(dstIp);
      const maxHops = opts.maxHops || cs.ids.length + 2;
      const hops = [];
      const seen = new Map(); // nodeId -> hop index
      let cur = startId;

      for (let step = 0; step < maxHops; step++) {
        const gw = cs.byId.get(cur);
        if (!gw) {
          return { status: 'blackhole', reason: 'unknown-node', at: cur, hops };
        }
        if (seen.has(cur)) {
          const cycleStart = seen.get(cur);
          const cycle = hops.slice(cycleStart).map((h) => h.node);
          cycle.push(cur);
          const repeatChoice = pick(cur);
          const repeatGw = cs.byId.get(cur);
          hops.push({
            index: hops.length + 1,
            node: cur,
            name: gw ? gw.name : cur,
            mode: repeatChoice.mode,
            tableHit: repeatChoice.tableHit,
            dual: repeatChoice.mode === 'dual',
            matchedPrefix: null,
            next: null,
            action: 'loop-repeat',
          });
          void repeatGw;
          return { status: 'loop', reason: 'cycle', at: cur, cycle, hops };
        }
        seen.set(cur, hops.length);

        const choice = pick(cur);
        const match = lpm(choice.table, dstInt);
        const hop = {
          index: hops.length + 1,
          node: gw.id,
          name: gw.name,
          mode: choice.mode,
          tableHit: choice.tableHit,
          dual: choice.mode === 'dual',
          matchedPrefix: match ? match.prefix : null,
          egress: match ? match.egress : null,
          next: match ? match.next : null,
          action: 'forward',
        };

        if (!match) {
          hop.action = 'drop-no-route';
          hops.push(hop);
          return { status: 'blackhole', reason: 'no-route', at: cur, hops };
        }

        const next = match.next;
        if (next === 'EDGE' || next === null) {
          hop.action = 'deliver';
          hops.push(hop);
          return { status: 'delivered', at: cur, hops, egress: match.egress };
        }
        if (!cs.byId.has(next)) {
          hop.action = 'drop-bad-next-hop';
          hops.push(hop);
          return { status: 'blackhole', reason: 'unknown-next-hop', at: cur, badNext: next, hops };
        }

        hop.next = next;
        hops.push(hop);
        cur = next;
      }
      return { status: 'ttl-exceeded', reason: 'max-hops', hops };
    }

    /**
     * 对外的测试包追踪。
     * @param state  { [gwId]: 'old' | 'new' | 'dual' | {version, tag?} }
     * @param packet { dst, tag?: 'old'|'new', source?: gwId, maxHops? }
     */
    function tracePacket(scenario, state, packet = {}) {
      const cs = scenario._compiled ? scenario : compileScenario(scenario);
      const dst = packet.dst || (cs.destinations[0] && cs.destinations[0].ip);
      if (!dst) throw new ScenarioError('测试包缺少目的 IP（dst）');
      ipToInt(dst);
      const tag = packet.tag === 'new' ? 'new' : 'old';
      const source = packet.source || cs.ingresses[0];
      if (!cs.byId.has(source)) throw new ScenarioError(`入口网关不存在: ${source}`);

      const norm = (id) => {
        const s = state && state[id] !== undefined ? state[id] : 'old';
        if (typeof s === 'string') return s;
        return s.mode || s.version || 'old';
      };

      const pick = (id) => {
        const mode = norm(id);
        const gw = cs.byId.get(id);
        if (mode === 'new') return { table: gw.new, mode: 'new', tableHit: 'new' };
        if (mode === 'dual') {
          return tag === 'new'
            ? { table: gw.new, mode: 'dual', tableHit: 'new' }
            : { table: gw.old, mode: 'dual', tableHit: 'old' };
        }
        return { table: gw.old, mode: 'old', tableHit: 'old' };
      };

      const result = walkPath(cs, pick, source, dst, { maxHops: packet.maxHops });
      result.dst = dst;
      result.source = source;
      result.tag = tag;
      return result;
    }

    /* ----------------------------- 安全判定 ----------------------------- */

    /** 检查给定选表回调下，所有入口 × 目的是否安全。返回违规列表。 */
    function evaluateForwarding(cs, pick, opts = {}) {
      const violations = [];
      let checks = 0;
      const ingresses = opts.ingresses || cs.ingresses;
      const destinations = opts.destinations || cs.destinations;
      for (const src of ingresses) {
        for (const d of destinations) {
          checks++;
          const r = walkPath(cs, pick, src, d.ip, { maxHops: cs.ids.length + 2 });
          if (r.status !== 'delivered') {
            violations.push({
              source: src,
              destination: d.ip,
              label: d.label,
              status: r.status,
              reason: r.reason,
              at: r.at,
              cycle: r.cycle || null,
              badNext: r.badNext || null,
              hops: r.hops,
            });
          }
        }
      }
      return { safe: violations.length === 0, violations, checks };
    }

    function maskPick(cs, mask) {
      return (id) => {
        const i = cs.ids.indexOf(id);
        const isNew = ((mask >> i) & 1) === 1;
        const gw = cs.byId.get(id);
        return isNew
          ? { table: gw.new, mode: 'new', tableHit: 'new' }
          : { table: gw.old, mode: 'old', tableHit: 'old' };
      };
    }

    /** 位掩码状态（1 = 新表）是否安全。带缓存。 */
    function makeMaskSafety(cs) {
      const cache = new Map();
      return function maskSafety(mask) {
        if (cache.has(mask)) return cache.get(mask);
        const res = evaluateForwarding(cs, maskPick(cs, mask));
        cache.set(mask, res);
        return res;
      };
    }

    function allVersionState(cs, version) {
      const state = {};
      for (const id of cs.ids) state[id] = version;
      return state;
    }

    function checkPurePlanes(cs) {
      const oldRes = evaluateForwarding(cs, (id) => {
        const gw = cs.byId.get(id);
        return { table: gw.old, mode: 'old', tableHit: 'old' };
      });
      const newRes = evaluateForwarding(cs, (id) => {
        const gw = cs.byId.get(id);
        return { table: gw.new, mode: 'new', tableHit: 'new' };
      });
      return { old: oldRes, next: newRes };
    }

    /* ----------------------- 顺序切换：穷举安全路径 ----------------------- */

    /**
     * 在位掩码格上做 BFS：从 0（全旧）出发，每次只允许把一台网关 0 -> 1，
     * 且新状态必须安全，直到 allOnes（全新）。
     * 找到则返回确切顺序；找不到则给出可达集合与“卡死前沿”证据。
     */
    function findSafeOrder(cs, maskSafety) {
      const n = cs.ids.length;
      const total = 1 << n;
      const allOnes = total - 1;
      const parent = new Int32Array(total).fill(-2); // -2 未访问
      const addedBit = new Int8Array(total).fill(-1);
      parent[0] = -1;
      const queue = [0];
      let head = 0;
      let visitedCount = 1;

      while (head < queue.length) {
        const mask = queue[head++];
        if (mask === allOnes) break;
        for (let i = 0; i < n; i++) {
          const bit = 1 << i;
          if (mask & bit) continue;
          const m2 = mask | bit;
          if (parent[m2] !== -2) continue;
          const safety = maskSafety(m2);
          if (!safety.safe) continue;
          parent[m2] = mask;
          addedBit[m2] = i;
          queue.push(m2);
          visitedCount++;
        }
      }

      if (parent[allOnes] !== -2) {
        // 重建路径
        const masks = [];
        const order = [];
        let cur = allOnes;
        while (cur !== 0) {
          masks.push(cur);
          order.push(cs.ids[addedBit[cur]]);
          cur = parent[cur];
        }
        masks.reverse();
        order.reverse();
        const steps = masks.map((m, k) => {
          const nodeId = order[k];
          const safety = maskSafety(m);
          return {
            order: k + 1,
            node: nodeId,
            name: cs.byId.get(nodeId).name,
            mask: m,
            safe: true,
            checks: safety.checks,
          };
        });
        return { feasible: true, order, steps, visitedCount, totalStates: total };
      }

      // 无解：收集所有可达安全状态，构造成对优先级约束与卡死证据
      const reachable = queue.slice();
      const constraints = derivePairConstraints(cs, maskSafety);
      const deadlocks = buildDeadlockWitness(cs, reachable, maskSafety);

      // 可达状态中 popcount 最大的若干个，展示“无论先动哪台都出事”
      return {
        feasible: false,
        order: null,
        steps: [],
        visitedCount,
        totalStates: total,
        reachableSafeStates: reachable.length,
        precedence: constraints.edges,
        cycles: constraints.cycles,
        deadlocks,
      };
    }

    /**
     * 成对必要约束：若不存在任何安全状态满足 a=新 且 b=旧，
     * 则安全迁移中 b 必须先于 a（边 b -> a）。
     */
    function derivePairConstraints(cs, maskSafety) {
      const n = cs.ids.length;
      // possible[a][b] = 存在安全掩码 a=1,b=0
      const possible = Array.from({ length: n }, () => new Uint8Array(n));
      const total = 1 << n;
      for (let mask = 0; mask < total; mask++) {
        const s = maskSafety(mask);
        if (!s.safe) continue;
        for (let a = 0; a < n; a++) {
          if (!(mask & (1 << a))) continue;
          for (let b = 0; b < n; b++) {
            if (a === b) continue;
            if (!(mask & (1 << b))) possible[a][b] = 1;
          }
        }
      }
      const edges = [];
      const adj = Array.from({ length: n }, () => []);
      for (let a = 0; a < n; a++) {
        for (let b = 0; b < n; b++) {
          if (a === b || possible[a][b]) continue;
          // a 新 / b 旧 的安全状态不存在 => b 先于 a
          edges.push({ from: cs.ids[b], to: cs.ids[a], reason: 'no-safe-state(a=new,b=old)' });
          adj[b].push(a);
        }
      }
      const cycles = detectCycles(cs.ids, adj);
      return { edges, cycles };
    }

    function detectCycles(ids, adj) {
      const color = new Uint8Array(ids.length); // 0 white 1 gray 2 black
      const stack = [];
      const cycles = [];
      function dfs(u) {
        color[u] = 1;
        stack.push(u);
        for (const v of adj[u]) {
          if (color[v] === 0) dfs(v);
          else if (color[v] === 1) {
            const start = stack.indexOf(v);
            const cyc = stack.slice(start).map((i) => ids[i]);
            cyc.push(ids[v]);
            cycles.push(cyc);
          }
        }
        stack.pop();
        color[u] = 2;
      }
      for (let i = 0; i < ids.length; i++) if (color[i] === 0) dfs(i);
      // 去重（按旋转规范化）
      const seen = new Set();
      const uniq = [];
      for (const c of cycles) {
        const core = c.slice(0, -1);
        const key = core.slice().sort().join('|');
        if (!seen.has(key)) {
          seen.add(key);
          uniq.push(c);
        }
      }
      return uniq;
    }

    /** 从可达安全状态里找最接近全量更新的“卡死”状态，并记录每个剩余翻转的失败证据。 */
    function buildDeadlockWitness(cs, reachableMasks, maskSafety) {
      const n = cs.ids.length;
      const byPop = reachableMasks
        .slice()
        .sort((a, b) => popcount(b) - popcount(a) || b - a);
      const witnesses = [];
      const chosen = [];
      for (const m of byPop) {
        if (!chosen.includes(popcount(m))) chosen.push(popcount(m));
        if (chosen.length >= 2) break;
      }
      for (const targetPop of chosen.slice(0, 2)) {
        const m = byPop.find((x) => popcount(x) === targetPop);
        if (m === undefined) continue;
        const candidates = [];
        for (let i = 0; i < n; i++) {
          const bit = 1 << i;
          if (m & bit) continue;
          const m2 = m | bit;
          const res = maskSafety(m2);
          if (res.safe) continue; // 不会出现在真正的死前沿，保险跳过
          const v = res.violations[0];
          candidates.push({
            node: cs.ids[i],
            name: cs.byId.get(cs.ids[i]).name,
            failure: summarizeViolation(v),
          });
        }
        if (candidates.length) {
          witnesses.push({
            updatedNodes: cs.ids.filter((_, i) => m & (1 << i)),
            pendingNodes: cs.ids.filter((_, i) => !(m & (1 << i))),
            candidates,
          });
        }
      }
      return witnesses;
    }

    function popcount(x) {
      let c = 0;
      while (x) {
        c += x & 1;
        x >>= 1;
      }
      return c;
    }

    function summarizeViolation(v) {
      if (!v) return { type: 'unknown' };
      if (v.status === 'loop') {
        return {
          type: 'loop',
          at: v.at,
          cycle: v.cycle,
          text: `环路：${(v.cycle || []).join(' → ')}`,
        };
      }
      if (v.status === 'blackhole') {
        if (v.reason === 'no-route') return { type: 'blackhole', at: v.at, text: `黑洞：${v.at} 没有匹配路由（无路可走）` };
        return { type: 'blackhole', at: v.at, badNext: v.badNext, text: `黑洞：${v.at} 的下一跳 ${v.badNext} 不可达` };
      }
      if (v.status === 'ttl-exceeded') return { type: 'ttl', text: '超过最大跳数仍未交付' };
      return { type: v.status, text: v.status };
    }

    /* ----------------------------- 双版本内存 ----------------------------- */

    function evaluateDualMemory(cs, limitOverrideMB) {
      const globalLimit = Number(limitOverrideMB) > 0 ? Number(limitOverrideMB) : cs.memoryLimitMB;
      const rows = cs.gateways.map((g) => {
        const oldMB = g.old.sizeMB;
        const newMB = g.new.sizeMB;
        const dualMB = Math.round((oldMB + newMB + cs.dualOverheadMB) * 100) / 100;
        return {
          node: g.id,
          name: g.name,
          oldMB,
          newMB,
          dualMB,
          capacityMB: g.memoryMB,
          nodeOk: dualMB <= g.memoryMB,
          overflowMB: Math.max(0, Math.round((dualMB - g.memoryMB) * 100) / 100),
        };
      });
      const totalOld = round1(rows.reduce((s, r) => s + r.oldMB, 0));
      const totalNew = round1(rows.reduce((s, r) => s + r.newMB, 0));
      const totalDual = round1(rows.reduce((s, r) => s + r.dualMB, 0));
      const nodeViolations = rows.filter((r) => !r.nodeOk);
      const globalOk = totalDual <= globalLimit;
      const feasible = globalOk && nodeViolations.length === 0;
      return {
        needed: true,
        rows,
        totalOld,
        totalNew,
        totalDual,
        globalLimitMB: globalLimit,
        globalOk,
        globalOverflowMB: globalOk ? 0 : round1(totalDual - globalLimit),
        nodeViolations,
        feasible,
      };
    }

    function round1(x) {
      return Math.round(x * 100) / 100;
    }

    /** 构造双版本标准三阶段方案（安装双表 -> 报文打标走新平面 -> 拆除旧表）。 */
    function buildDualPlan(cs, mem) {
      const install = cs.ids.map((id, i) => ({
        phase: 1,
        phaseName: '安装双表（控制面仍用旧表转发）',
        order: i + 1,
        node: id,
        name: cs.byId.get(id).name,
        op: 'install-dual',
      }));
      const cutover = [
        {
          phase: 2,
          phaseName: '入口打标切换到新版本平面',
          op: 'tag-cutover',
          node: null,
          name: '所有入口网关',
        },
      ];
      const remove = cs.ids.map((id, i) => ({
        phase: 3,
        phaseName: '拆除旧表，仅保留新表',
        order: i + 1,
        node: id,
        name: cs.byId.get(id).name,
        op: 'remove-old',
      }));
      return {
        memory: mem,
        phases: [
          {
            phase: 1,
            title: '① 逐台安装新表，与旧表双版本常驻',
            safety: '未打标报文始终命中旧表，行为与全旧平面一致，逐台安装安全。',
            operations: install,
          },
          {
            phase: 2,
            title: '② 入口对报文打版本标记，整体切到新表平面',
            safety: '所有网关均已双表常驻；带 new 标记的报文在每一跳都命中新表，等价于全新平面（已验证安全）。',
            operations: cutover,
          },
          {
            phase: 3,
            title: '③ 逐台删除旧表',
            safety: '转发已全部走新表，删除旧表不影响报文；完成后状态为全新平面。',
            operations: remove,
          },
        ],
      };
    }

    /* ------------------------------- 总分析 ------------------------------- */

    function analyzeScenario(rawScenario, opts = {}) {
      const cs = compileScenario(rawScenario);
      const planes = checkPurePlanes(cs);

      const result = {
        id: cs.id,
        name: cs.name,
        description: cs.description,
        gatewayCount: cs.ids.length,
        ingresses: cs.ingresses,
        destinations: cs.destinations,
        memoryLimitMB: cs.memoryLimitMB,
        purePlanes: {
          old: { safe: planes.old.safe, checks: planes.old.checks, violations: planes.old.violations.slice(0, 8) },
          new: { safe: planes.next.safe, checks: planes.next.checks, violations: planes.next.violations.slice(0, 8) },
        },
      };

      if (!planes.old.safe) {
        result.verdict = 'invalid-old';
        result.headline = '初始旧转发表本身就不安全，无法开始平滑切换';
        result.order = { feasible: false };
        return result;
      }
      if (!planes.next.safe) {
        result.verdict = 'invalid-new';
        result.headline = '目标新转发表本身存在环路/黑洞，应先修正新表';
        result.order = { feasible: false };
        return result;
      }

      const maskSafety = makeMaskSafety(cs);
      const order = findSafeOrder(cs, maskSafety);
      result.order = order;

      // 额外：只翻某一台是否安全（用于“错误第一跳”警示）
      const firstFlipWarnings = [];
      cs.ids.forEach((id, i) => {
        const m = 1 << i;
        const r = maskSafety(m);
        if (!r.safe) {
          firstFlipWarnings.push({
            node: id,
            name: cs.byId.get(id).name,
            failure: summarizeViolation(r.violations[0]),
          });
        }
      });
      result.firstFlipWarnings = firstFlipWarnings;

      if (order.feasible) {
        result.verdict = 'order-only';
        result.headline = `存在安全更新顺序：按 ${order.steps.map((s) => s.name).join(' → ')} 逐台切换，任何中间状态都无环、无黑洞，无需双表。`;
        return result;
      }

      // 顺序不够 -> 双版本 + 内存裁决
      const limitOverride = opts.memoryLimitMB;
      const mem = evaluateDualMemory(cs, limitOverride);
      result.dualMemory = mem;
      if (mem.feasible) {
        result.verdict = 'dual-required';
        result.headline = `不存在安全的逐台更新顺序（存在循环依赖）；可启用双版本转发，双表总内存 ${mem.totalDual}MB ≤ 上限 ${mem.globalLimitMB}MB。`;
        result.dualPlan = buildDualPlan(cs, mem);
      } else {
        result.verdict = 'rejected-memory';
        const reasons = [];
        if (!mem.globalOk) {
          reasons.push(`双表总内存 ${mem.totalDual}MB 超过全局上限 ${mem.globalLimitMB}MB（超出 ${mem.globalOverflowMB}MB）`);
        }
        for (const v of mem.nodeViolations) {
          reasons.push(`${v.name}(${v.node}) 双表需 ${v.dualMB}MB，超过该机内存上限 ${v.capacityMB}MB（超出 ${v.overflowMB}MB）`);
        }
        result.rejectReasons = reasons;
        result.headline = `顺序切换无解，而双版本转发内存不足，已明确拒绝该切换方案：${reasons.join('；')}`;
        // 仍然给出“假设内存足够”的双版本步骤，便于展示，但标记 blocked
        result.dualPlan = buildDualPlan(cs, mem);
        result.dualPlan.blocked = true;
      }
      return result;
    }

    /* ------------------------- 部署 + 确认丢失模拟 ------------------------- */

    function mulberry32(seed) {
      let a = seed >>> 0;
      return function () {
        a |= 0;
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }

    /**
     * 模拟一批部署操作及其确认。
     * operations: [{ node, op: 'switch-new' | 'install-dual' | 'remove-old' | ... }]
     * loss: { mode: 'none'|'random'|'all'|'manual', rate?, seed?, lostNodes?:[id] }
     * reality: 'applied'（确认在回程丢失，实际已生效）
     *        | 'dropped'（请求丢失，实际未生效）
     *        | 'random'（每条丢失确认随机决定真相）
     */
    function simulateDeploy(operations, loss = {}, reality = 'applied') {
      const rand = mulberry32(loss.seed || 1);
      const rate = loss.rate == null ? 0.4 : Number(loss.rate);
      const manual = new Set(loss.lostNodes || []);
      const actual = {};
      const records = operations.map((op, i) => {
        let acked;
        if (loss.mode === 'none') acked = true;
        else if (loss.mode === 'all') acked = false;
        else if (loss.mode === 'manual') acked = !manual.has(op.node + ':' + (op.op || '')) && !manual.has(op.node);
        else acked = rand() >= rate; // random

        let applied;
        if (acked) applied = true;
        else if (reality === 'dropped') applied = false;
        else if (reality === 'applied') applied = true;
        else applied = rand() >= 0.5; // random reality

        if (applied && op.node) {
          if (op.op === 'switch-new') actual[op.node] = 'new';
          else if (op.op === 'install-dual') actual[op.node] = 'dual';
          else if (op.op === 'remove-old') actual[op.node] = 'new';
          else if (op.to) actual[op.node] = op.to;
        }
        return { index: i + 1, ...op, acked, applied, confirmation: acked ? 'ack' : 'lost' };
      });
      return { records, actual };
    }

    module.exports = {
      ScenarioError,
      ipToInt,
      prefixToMatcher,
      lpm,
      compileScenario,
      tracePacket,
      analyzeScenario,
      checkPurePlanes,
      findSafeOrder,
      makeMaskSafety,
      evaluateDualMemory,
      buildDualPlan,
      simulateDeploy,
      mulberry32,
    };

  })(__coreModule, __coreModule.exports);
  var core = __coreModule.exports;

  var __scModule = { exports: {} };
  (function (module, exports) {
    'use strict';

    /**
     * 内置演示场景。所有场景的“全旧平面”和“全新平面”本身都必须端到端安全，
     * 中间混合态是否安全由 core 穷举判定。坐标 x/y 用于网页拓扑图。
     */

    const scenarios = [
      /* ---------------- 场景一：出口迁移，顺序可行（先更新 g2 会成环） ---------------- */
      {
        id: 'egress-order',
        name: '① 出口迁移 · 顺序可解',
        description:
          '服务器网段 10.10.0.0/24 的出口从 g2 迁到 g1。若先把 g2 切到新表，g2→g1(旧表)→g2 立即成环；正确顺序是先切新出口 g1。',
        memoryLimitMB: 1024,
        destinations: [{ ip: '10.10.0.10', label: '服务器网段' }],
        links: [
          ['g3', 'g1'],
          ['g1', 'g2'],
          ['g1', 'g4'],
          ['g2', 'g4'],
          ['g3', 'g5'],
          ['g5', 'g4'],
        ],
        gateways: [
          {
            id: 'g1', name: '网关1·新出口', x: 470, y: 120, memoryMB: 256,
            old: { sizeMB: 96, rules: [{ prefix: '10.10.0.0/24', next: 'g2' }] },
            new: { sizeMB: 128, rules: [{ prefix: '10.10.0.0/24', next: 'EDGE', egress: 'eth1·新出口' }] },
          },
          {
            id: 'g2', name: '网关2·旧出口', x: 560, y: 330, memoryMB: 256,
            old: { sizeMB: 96, rules: [{ prefix: '10.10.0.0/24', next: 'EDGE', egress: 'eth0·旧出口' }] },
            new: { sizeMB: 120, rules: [{ prefix: '10.10.0.0/24', next: 'g1' }] },
          },
          {
            id: 'g3', name: '网关3·左侧接入', x: 140, y: 140, memoryMB: 128,
            old: { sizeMB: 48, rules: [{ prefix: '10.10.0.0/24', next: 'g1' }] },
            new: { sizeMB: 52, rules: [{ prefix: '10.10.0.0/24', next: 'g1' }] },
          },
          {
            id: 'g4', name: '网关4·右侧接入', x: 830, y: 230, memoryMB: 128,
            old: { sizeMB: 64, rules: [{ prefix: '10.10.0.0/24', next: 'g2' }] },
            new: { sizeMB: 88, rules: [{ prefix: '10.10.0.0/24', next: 'g1' }] },
          },
          {
            id: 'g5', name: '网关5·分支接入', x: 250, y: 390, memoryMB: 128,
            old: { sizeMB: 32, rules: [{ prefix: '10.10.0.0/24', next: 'g3' }] },
            new: { sizeMB: 40, rules: [{ prefix: '10.10.0.0/24', next: 'g4' }] },
          },
        ],
      },

      /* ---------------- 场景二：双目的相向迁移，循环依赖，需双版本 ---------------- */
      {
        id: 'dual-cycle',
        name: '② 双向迁移 · 顺序无解需双表',
        description:
          '业务 A(10.1.0.0/24) 出口由 g2 迁到 g1，要求 g1 先于 g2；业务 B(10.2.0.0/24) 出口反向由 g1 迁到 g2，要求 g2 先于 g1。任何一台先切都会让其中一个业务成环，只能双版本转发。',
        memoryLimitMB: 1024,
        destinations: [
          { ip: '10.1.0.10', label: '业务A' },
          { ip: '10.2.0.20', label: '业务B' },
        ],
        links: [
          ['g3', 'g1'],
          ['g1', 'g2'],
          ['g2', 'g4'],
          ['g3', 'g5'],
        ],
        gateways: [
          {
            id: 'g1', name: '网关1·核心', x: 430, y: 150, memoryMB: 256,
            old: {
              sizeMB: 72,
              rules: [
                { prefix: '10.1.0.0/24', next: 'g2' },
                { prefix: '10.2.0.0/24', next: 'EDGE', egress: 'B-出口@g1' },
              ],
            },
            new: {
              sizeMB: 88,
              rules: [
                { prefix: '10.1.0.0/24', next: 'EDGE', egress: 'A-出口@g1' },
                { prefix: '10.2.0.0/24', next: 'g2' },
              ],
            },
          },
          {
            id: 'g2', name: '网关2·核心', x: 560, y: 330, memoryMB: 256,
            old: {
              sizeMB: 72,
              rules: [
                { prefix: '10.1.0.0/24', next: 'EDGE', egress: 'A-出口@g2' },
                { prefix: '10.2.0.0/24', next: 'g1' },
              ],
            },
            new: {
              sizeMB: 88,
              rules: [
                { prefix: '10.1.0.0/24', next: 'g1' },
                { prefix: '10.2.0.0/24', next: 'EDGE', egress: 'B-出口@g2' },
              ],
            },
          },
          {
            id: 'g3', name: '网关3·左侧接入', x: 150, y: 150, memoryMB: 128,
            old: {
              sizeMB: 40,
              rules: [
                { prefix: '10.1.0.0/24', next: 'g1' },
                { prefix: '10.2.0.0/24', next: 'g1' },
              ],
            },
            new: {
              sizeMB: 44,
              rules: [
                { prefix: '10.1.0.0/24', next: 'g1' },
                { prefix: '10.2.0.0/24', next: 'g1' },
              ],
            },
          },
          {
            id: 'g4', name: '网关4·右侧接入', x: 830, y: 230, memoryMB: 128,
            old: {
              sizeMB: 44,
              rules: [
                { prefix: '10.1.0.0/24', next: 'g2' },
                { prefix: '10.2.0.0/24', next: 'g2' },
              ],
            },
            new: {
              sizeMB: 48,
              rules: [
                { prefix: '10.1.0.0/24', next: 'g2' },
                { prefix: '10.2.0.0/24', next: 'g2' },
              ],
            },
          },
          {
            id: 'g5', name: '网关5·分支接入', x: 250, y: 390, memoryMB: 128,
            old: {
              sizeMB: 24,
              rules: [
                { prefix: '10.1.0.0/24', next: 'g3' },
                { prefix: '10.2.0.0/24', next: 'g3' },
              ],
            },
            new: {
              sizeMB: 28,
              rules: [
                { prefix: '10.1.0.0/24', next: 'g3' },
                { prefix: '10.2.0.0/24', next: 'g3' },
              ],
            },
          },
        ],
      },

      /* ---------------- 场景三：同样的循环依赖，但双表超内存 -> 拒绝 ---------------- */
      {
        id: 'memory-reject',
        name: '③ 大表内存不足 · 明确拒绝',
        description:
          '六台网关都承载海量明细路由，双版本常驻总内存超过全局上限 1024MB。顺序依然无解，因此系统必须明确拒绝切换，而不是冒险下发。可在上方调高内存上限后重新裁决。',
        memoryLimitMB: 1024,
        destinations: [
          { ip: '10.1.0.10', label: '业务A' },
          { ip: '10.2.0.20', label: '业务B' },
        ],
        links: [
          ['g3', 'g1'],
          ['g5', 'g3'],
          ['g1', 'g2'],
          ['g2', 'g4'],
          ['g4', 'g6'],
        ],
        gateways: [
          {
            id: 'g1', name: '网关1·核心', x: 400, y: 150, memoryMB: 1024,
            old: {
              sizeMB: 220,
              rules: [
                { prefix: '10.1.0.0/24', next: 'g2' },
                { prefix: '10.2.0.0/24', next: 'EDGE', egress: 'B@g1' },
              ],
            },
            new: {
              sizeMB: 260,
              rules: [
                { prefix: '10.1.0.0/24', next: 'EDGE', egress: 'A@g1' },
                { prefix: '10.2.0.0/24', next: 'g2' },
              ],
            },
          },
          {
            id: 'g2', name: '网关2·核心', x: 560, y: 330, memoryMB: 1024,
            old: {
              sizeMB: 220,
              rules: [
                { prefix: '10.1.0.0/24', next: 'EDGE', egress: 'A@g2' },
                { prefix: '10.2.0.0/24', next: 'g1' },
              ],
            },
            new: {
              sizeMB: 260,
              rules: [
                { prefix: '10.1.0.0/24', next: 'g1' },
                { prefix: '10.2.0.0/24', next: 'EDGE', egress: 'B@g2' },
              ],
            },
          },
          {
            id: 'g3', name: '网关3·接入', x: 140, y: 130, memoryMB: 512,
            old: {
              sizeMB: 120,
              rules: [
                { prefix: '10.1.0.0/24', next: 'g1' },
                { prefix: '10.2.0.0/24', next: 'g1' },
              ],
            },
            new: {
              sizeMB: 150,
              rules: [
                { prefix: '10.1.0.0/24', next: 'g1' },
                { prefix: '10.2.0.0/24', next: 'g1' },
              ],
            },
          },
          {
            id: 'g4', name: '网关4·接入', x: 840, y: 150, memoryMB: 512,
            old: {
              sizeMB: 120,
              rules: [
                { prefix: '10.1.0.0/24', next: 'g2' },
                { prefix: '10.2.0.0/24', next: 'g2' },
              ],
            },
            new: {
              sizeMB: 150,
              rules: [
                { prefix: '10.1.0.0/24', next: 'g2' },
                { prefix: '10.2.0.0/24', next: 'g2' },
              ],
            },
          },
          {
            id: 'g5', name: '网关5·分支', x: 230, y: 390, memoryMB: 512,
            old: {
              sizeMB: 96,
              rules: [
                { prefix: '10.1.0.0/24', next: 'g3' },
                { prefix: '10.2.0.0/24', next: 'g3' },
              ],
            },
            new: {
              sizeMB: 120,
              rules: [
                { prefix: '10.1.0.0/24', next: 'g3' },
                { prefix: '10.2.0.0/24', next: 'g3' },
              ],
            },
          },
          {
            id: 'g6', name: '网关6·分支', x: 800, y: 400, memoryMB: 512,
            old: {
              sizeMB: 96,
              rules: [
                { prefix: '10.1.0.0/24', next: 'g4' },
                { prefix: '10.2.0.0/24', next: 'g4' },
              ],
            },
            new: {
              sizeMB: 120,
              rules: [
                { prefix: '10.1.0.0/24', next: 'g4' },
                { prefix: '10.2.0.0/24', next: 'g4' },
              ],
            },
          },
        ],
      },

      /* ---------------- 场景四：新节点旧表无路由，错误顺序 -> 黑洞 ---------------- */
      {
        id: 'blackhole-order',
        name: '④ 新出口未就绪 · 黑洞陷阱',
        description:
          '目的网段 10.30.0.0/24 的新出口是 g3，但 g3 的旧表里没有这条路由。若先切 g1 或 g2，报文会被送进仍是旧表的 g3 后直接丢弃（无路可走）；必须先把 g3 切成新表。',
        memoryLimitMB: 1024,
        destinations: [{ ip: '10.30.0.10', label: '新业务网段' }],
        links: [
          ['g4', 'g1'],
          ['g1', 'g2'],
          ['g1', 'g3'],
          ['g2', 'g3'],
        ],
        gateways: [
          {
            id: 'g1', name: '网关1·入口汇聚', x: 280, y: 210, memoryMB: 256, ingress: true,
            old: { sizeMB: 56, rules: [{ prefix: '10.30.0.0/24', next: 'g2' }] },
            new: { sizeMB: 70, rules: [{ prefix: '10.30.0.0/24', next: 'g3' }] },
          },
          {
            id: 'g2', name: '网关2·旧出口', x: 540, y: 120, memoryMB: 256, ingress: false,
            old: { sizeMB: 64, rules: [{ prefix: '10.30.0.0/24', next: 'EDGE', egress: '旧出口' }] },
            new: { sizeMB: 72, rules: [{ prefix: '10.30.0.0/24', next: 'g3' }] },
          },
          {
            id: 'g3', name: '网关3·新出口', x: 620, y: 350, memoryMB: 256, ingress: false,
            // 旧表中没有 10.30 路由 —— 混合态黑洞的来源
            old: { sizeMB: 20, rules: [{ prefix: '192.168.99.0/24', next: 'EDGE', egress: '管理网段' }] },
            new: { sizeMB: 80, rules: [{ prefix: '10.30.0.0/24', next: 'EDGE', egress: '新出口' }] },
          },
          {
            id: 'g4', name: '网关4·分支入口', x: 110, y: 390, memoryMB: 128, ingress: true,
            old: { sizeMB: 28, rules: [{ prefix: '10.30.0.0/24', next: 'g1' }] },
            new: { sizeMB: 32, rules: [{ prefix: '10.30.0.0/24', next: 'g1' }] },
          },
        ],
      },
    ];

    module.exports = { scenarios };

  })(__scModule, __scModule.exports);
  var scenarios = __scModule.exports.scenarios;

  var api = { core: core, scenarios: scenarios };
  var root = typeof window !== 'undefined' ? window : globalThis;
  root.AppBundle = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
