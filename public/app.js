'use strict';

/* 网关安全切换台 —— 前端逻辑。判定全部走 window.AppBundle（与 Node API 同源的核心）。 */

(function () {
  const { core, scenarios: BUILTIN } = window.AppBundle;

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const STATUS_TEXT = {
    delivered: '交付成功',
    loop: '检测到环路',
    blackhole: '黑洞 / 无路可走',
    'ttl-exceeded': '超过最大跳数',
  };
  const STATUS_COLOR = {
    delivered: '#16a34a',
    loop: '#dc2626',
    blackhole: '#ea580c',
    'ttl-exceeded': '#d97706',
  };

  const S = {
    scenarioId: BUILTIN[0].id,
    scenario: structuredClone(BUILTIN[0]),
    limit: BUILTIN[0].memoryLimitMB,
    actual: {},
    unacked: {},
    confirmed: {},
    deployLog: [],
    deploying: false,
    tab: 'plan',
    selectedNode: BUILTIN[0].gateways[0].id,
    trace: null,
    loss: { mode: 'random', rate: 0.4, reality: 'applied', seed: (Math.random() * 1e9) | 0 },
  };
  BUILTIN[0].gateways.forEach((g) => (S.actual[g.id] = 'old'));

  /* ------------------------------- 工具 ------------------------------- */

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

  const ICON_PATHS = {
    check: '<polyline points="20 6 9 17 4 12"/>',
    checkCircle: '<circle cx="12" cy="12" r="10"/><polyline points="9 12 11.2 14.2 15.5 9.5"/>',
    ban: '<circle cx="12" cy="12" r="10"/><line x1="4.9" y1="4.9" x2="19.1" y2="19.1"/>',
    alert: '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
    octagonX: '<polygon points="7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/>',
    branch: '<line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
    layers: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
    send: '<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>',
    package: '<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/>',
    loop: '<polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>',
    clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    shieldCheck: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 12 11.2 14.2 15 10.2"/>',
    shuffle: '<polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/>',
    cpu: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><line x1="9" y1="1" x2="9" y2="4"/><line x1="15" y1="1" x2="15" y2="4"/><line x1="9" y1="20" x2="9" y2="23"/><line x1="15" y1="20" x2="15" y2="23"/><line x1="20" y1="9" x2="23" y2="9"/><line x1="20" y1="14" x2="23" y2="14"/><line x1="1" y1="9" x2="4" y2="9"/><line x1="1" y1="14" x2="4" y2="14"/>',
    table: '<rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="15" x2="21" y2="15"/><line x1="12" y1="3" x2="12" y2="21"/>',
    tag: '<path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/>',
  };
  function icon(name) {
    const body = ICON_PATHS[name] || ICON_PATHS.alert;
    return `<svg class="ic ic-${name}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  }

  let toastTimer = null;
  function toast(msg, kind = '') {
    const el = $('#toast');
    el.textContent = msg;
    el.className = 'toast ' + (kind || '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
  }

  function getAnalysis() {
    try {
      return core.analyzeScenario(S.scenario, { memoryLimitMB: Number(S.limit) || undefined });
    } catch (e) {
      return { verdict: 'scenario-error', headline: e.message, _error: e };
    }
  }

  function actualOf(id) { return S.actual[id] || 'old'; }

  function nodeCoord(id) {
    const g = S.scenario.gateways.find((x) => x.id === id);
    return g ? { x: g.x || 0, y: g.y || 0 } : null;
  }

  /* ----------------------------- 场景 Tabs ----------------------------- */

  function renderScenarioTabs() {
    $('#scenarioTabs').innerHTML = BUILTIN.map((s) => `
      <button class="scenario-tab ${s.id === S.scenarioId ? 'active' : ''}" data-act="select-scenario" data-id="${esc(s.id)}">
        ${esc(s.name)}
        <small>${esc(s.description.slice(0, 46))}…</small>
      </button>`).join('');
  }

  function loadScenario(id) {
    const s = BUILTIN.find((x) => x.id === id);
    if (!s) return;
    S.scenarioId = id;
    S.scenario = structuredClone(s);
    S.limit = s.memoryLimitMB;
    S.actual = {};
    S.unacked = {};
    S.confirmed = {};
    S.deployLog = [];
    S.trace = null;
    S.deploying = false;
    S.selectedNode = s.gateways[0].id;
    s.gateways.forEach((g) => (S.actual[g.id] = 'old'));
    $('#capInput').value = S.limit;
    $('#capRange').value = Math.min(4096, Math.max(128, S.limit));
    $('#scenarioTitle').textContent = s.name;
    $('#scenarioDesc').textContent = s.description;
    initProbeControls();
    renderAll();
  }

  function loadScenarioObject(obj) {
    S.scenario = obj;
    S.scenarioId = obj.id || 'custom';
    S.limit = Number(obj.memoryLimitMB) > 0 ? Number(obj.memoryLimitMB) : 1024;
    S.actual = {};
    S.unacked = {};
    S.confirmed = {};
    S.deployLog = [];
    S.trace = null;
    S.selectedNode = obj.gateways[0].id;
    obj.gateways.forEach((g) => (S.actual[g.id] = 'old'));
    $('#capInput').value = S.limit;
    $('#capRange').value = Math.min(4096, Math.max(128, S.limit));
    $('#scenarioTitle').textContent = obj.name || '自定义场景';
    $('#scenarioDesc').textContent = obj.description || '';
    initProbeControls();
    renderAll();
  }

  function initProbeControls() {
    const sources = S.scenario.gateways;
    $('#probeSource').innerHTML = sources
      .map((g) => `<option value="${esc(g.id)}" ${g.ingress ? '' : ''}>${esc(g.name)}（${esc(g.id)}）${g.ingress ? '·入口' : ''}</option>`)
      .join('');
    const firstIngress = S.scenario.gateways.find((g) => g.ingress) || S.scenario.gateways[0];
    $('#probeSource').value = firstIngress.id;
    $('#dstList').innerHTML = (S.scenario.destinations || [])
      .map((d) => `<option value="${esc(d.ip)}">${esc(d.label || '')}</option>`).join('');
    $('#probeDst').value = S.scenario.destinations[0] ? S.scenario.destinations[0].ip : '';
    $('#probeTag').value = 'old';
  }

  /* ------------------------------ 裁决横幅 ------------------------------ */

  function renderVerdict(a) {
    const el = $('#verdict');
    if (!a) {
      el.innerHTML = `<div class="verdict verdict-invalid"><div class="verdict-head"><div class="verdict-icon">${icon('alert')}</div>
        <div><h2>场景无法分析</h2><p>${esc(getAnalysis()._error ? getAnalysis()._error.message : '')}</p></div></div></div>`;
      return;
    }
    const map = {
      'order-only': ['verdict-order', 'checkCircle'],
      'dual-required': ['verdict-dual', 'layers'],
      'rejected-memory': ['verdict-reject', 'octagonX'],
      'invalid-old': ['verdict-invalid', 'ban'],
      'invalid-new': ['verdict-invalid', 'ban'],
    };
    const [cls, iconKey] = map[a.verdict] || ['verdict-invalid', 'alert'];
    const checks = a.purePlanes ? a.purePlanes.old.checks : 0;
    const search = a.order && a.order.totalStates ? `${a.order.visitedCount}/${a.order.totalStates}` : '—';
    el.className = 'verdict-slot';
    el.innerHTML = `
      <div class="verdict ${cls}">
        <div class="verdict-head">
          <div class="verdict-icon">${icon(iconKey)}</div>
          <div>
            <h2>${esc(verdictTitle(a))}</h2>
            <p>${esc(a.headline)}</p>
          </div>
          <div class="verdict-stats">
            <div class="vstat"><b>${a.gatewayCount}</b><span>模拟网关</span></div>
            <div class="vstat"><b>${(a.destinations || []).length}</b><span>受监测目的</span></div>
            <div class="vstat"><b>${checks}</b><span>入口×目的 校验</span></div>
            <div class="vstat"><b>${search}</b><span>搜索安全状态</span></div>
          </div>
        </div>
      </div>`;
  }

  function verdictTitle(a) {
    switch (a.verdict) {
      case 'order-only': return '裁决：仅靠更新顺序即可安全切换，无需双表';
      case 'dual-required': return '裁决：顺序无解 → 启用双版本转发（内存满足）';
      case 'rejected-memory': return '裁决：顺序无解且双表超内存 → 明确拒绝，禁止下发';
      case 'invalid-old': return '初始旧表不安全';
      case 'invalid-new': return '目标新表不安全';
      default: return '场景输入有误';
    }
  }

  /* ------------------------------- 拓扑图 ------------------------------- */

  function renderTopology() {
    const svg = $('#topology');
    if (!window.AppBundle) return;
    const W = 960, H = 470;
    let html = `<defs>
      <linearGradient id="dualGrad" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#8b5cf6"/><stop offset="100%" stop-color="#6d28d9"/>
      </linearGradient>
    </defs>`;

    // 基础链路
    for (const pair of S.scenario.links || []) {
      const p = nodeCoord(pair[0]), q = nodeCoord(pair[1]);
      if (!p || !q) continue;
      html += `<line class="topo-link" x1="${p.x}" y1="${p.y}" x2="${q.x}" y2="${q.y}"/>`;
    }

    // 追踪轨迹
    const tr = S.trace;
    let traceColor = '#94a3b8';
    if (tr) {
      traceColor = STATUS_COLOR[tr.status] || '#94a3b8';
      const pts = tr.hops
        .map((h) => nodeCoord(h.node))
        .filter(Boolean)
        .map((p) => `${p.x},${p.y}`);
      if (pts.length >= 2) {
        const d = 'M' + pts.join(' L');
        html += `<path d="${d}" class="topo-link-trace" stroke="${traceColor}" opacity=".28" stroke-width="11"/>`;
        html += `<path d="${d}" class="topo-link-trace" stroke="${traceColor}">
          <circle r="7" fill="#ffffff" stroke="${traceColor}" stroke-width="3">
            <animateMotion dur="1.7s" repeatCount="indefinite" path="${d}"/>
          </circle>
        </path>`;
      }
    }

    // 节点
    const firstVisit = {};
    if (tr) tr.hops.forEach((h) => { if (firstVisit[h.node] === undefined) firstVisit[h.node] = h.index; });
    const finalNode = tr && tr.hops.length ? tr.hops[tr.hops.length - 1].node : null;

    for (const g of S.scenario.gateways) {
      const v = actualOf(g.id);
      const fill = v === 'new' ? '#0d9f6e' : v === 'dual' ? 'url(#dualGrad)' : '#64748b';
      const verText = v === 'new' ? '新' : v === 'dual' ? '双' : '旧';
      const isSel = S.selectedNode === g.id;
      const visited = firstVisit[g.id] !== undefined;
      html += `<g class="tnode ${isSel ? 'selected' : ''}" data-act="select-node" data-node="${esc(g.id)}">`;
      if (S.unacked[g.id]) html += `<circle class="unacked-ring" cx="${g.x}" cy="${g.y}" r="35"/>`;
      if (visited) html += `<circle class="visited-ring" cx="${g.x}" cy="${g.y}" r="32" stroke="${traceColor}"/>`;
      html += `<circle class="body" cx="${g.x}" cy="${g.y}" r="27" fill="${fill}"/>`;
      html += `<text class="t-ver" x="${g.x}" y="${g.y + 4}">${verText}</text>`;
      if (g.ingress) {
        html += `<g class="ingress-tag"><rect x="${g.x - 18}" y="${g.y - 48}" width="36" height="17" rx="8.5"/>
          <text x="${g.x}" y="${g.y - 36}">入口</text></g>`;
      }
      if (visited && firstVisit[g.id] !== undefined) {
        html += `<g class="hop-badge"><circle cx="${g.x + 22}" cy="${g.y - 22}" r="11" fill="${traceColor}"/>
          <text x="${g.x + 22}" y="${g.y - 21}">${firstVisit[g.id]}</text></g>`;
      }
      html += `<text class="t-name" x="${g.x}" y="${g.y + 44}">${esc(g.name)}</text>`;
      html += `<text class="t-id" x="${g.x}" y="${g.y + 59}">${esc(g.id)}${S.unacked[g.id] ? ' · ACK丢失' : ''}</text>`;
      if (tr && tr.status === 'delivered' && finalNode === g.id) {
        html += `<text x="${g.x}" y="${g.y - 38}" text-anchor="middle" font-size="12" font-weight="800" fill="#16a34a">✓ EDGE 交付</text>`;
      }
      html += `</g>`;
    }
    svg.innerHTML = html;
  }

  /* ------------------------------ 实际状态条 ------------------------------ */

  function renderActualBar() {
    $('#actualBar').innerHTML = S.scenario.gateways.map((g) => {
      const v = actualOf(g.id);
      const seg = (ver, label, cls) =>
        `<button class="${v === ver ? 'on-' + cls : ''}" data-act="set-actual" data-node="${esc(g.id)}" data-ver="${ver}">${label}</button>`;
      return `<span class="actual-chip">
        ${esc(g.name)}
        <span class="seg">${seg('old', '旧', 'old')}${seg('new', '新', 'new')}${seg('dual', '双', 'dual')}</span>
        ${S.unacked[g.id] ? '<span class="ack-lost">⚠ 确认丢失·未知</span>' : (S.confirmed[g.id] === 'ack' ? '<span class="mem-ok">✓已确认</span>' : '')}
      </span>`;
    }).join('');
  }

  /* ------------------------------- 探针结果 ------------------------------- */

  function currentProbeArgs() {
    return {
      source: $('#probeSource').value,
      dst: $('#probeDst').value.trim(),
      tag: $('#probeTag').value,
    };
  }

  function sendProbe(auto = false) {
    const args = currentProbeArgs();
    if (!args.dst) { if (!auto) toast('请填写测试包目的 IP', 'err'); return; }
    const state = {};
    S.scenario.gateways.forEach((g) => (state[g.id] = actualOf(g.id)));
    try {
      S.trace = core.tracePacket(S.scenario, state, args);
    } catch (e) {
      S.trace = null;
      renderTraceError(e.message);
      renderTopology();
      if (!auto) toast(e.message, 'err');
      return;
    }
    renderTrace();
    renderTopology();
    if (auto) {
      setTimeout(() => $('#traceResult').scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 120);
    }
  }

  function renderTraceError(msg) {
    $('#traceResult').innerHTML = `<div class="trace-empty" style="border-color:#f3b4b4;color:#b31b1b;background:#fff5f5">探针无法构造：${esc(msg)}</div>`;
  }

  function renderTrace() {
    const tr = S.trace;
    const box = $('#traceResult');
    if (!tr) {
      box.innerHTML = `<div class="trace-empty">选择入口与目的 IP 后点击「投递测试包」，这里会逐跳显示实际命中的是旧表还是新表。</div>`;
      return;
    }
    const color = STATUS_COLOR[tr.status];
    const summaryDesc =
      tr.status === 'delivered'
        ? `途经 ${tr.hops.length} 跳，从 EDGE 出口交付${tr.egress ? '（' + esc(tr.egress) + '）' : ''}`
        : tr.status === 'loop'
          ? `报文在 ${esc(tr.at)} 处重复出现，环路：${(tr.cycle || []).map(esc).join(' → ')}`
          : tr.reason === 'no-route'
            ? `网关 ${esc(tr.at)} 当前实际运行的表中没有匹配前缀，报文被丢弃（无路可走）`
            : `下一跳 ${esc(tr.badNext || tr.at)} 不可达，报文被丢弃`;

    const traceIcon = tr.status === 'delivered' ? 'checkCircle' : tr.status === 'loop' ? 'loop' : tr.status === 'blackhole' ? 'octagonX' : 'clock';
    box.innerHTML = `
      <div class="trace-summary ${esc(tr.status)}">
        <span class="ts-icon">${icon(traceIcon)}</span>
        <div><b>${STATUS_TEXT[tr.status] || tr.status}</b><div>${summaryDesc}</div></div>
        <span class="ts-spacer"></span>
        <span class="ts-meta">${esc(tr.source)} → ${esc(tr.dst)}<br/>tag=${esc(tr.tag)} · ${tr.hops.length} 跳记录</span>
      </div>
      <ol class="hop-list">${tr.hops.map(renderHop).join('')}</ol>`;
    void color;
  }

  function renderHop(h) {
    const bad = h.action === 'drop-no-route' || h.action === 'drop-bad-next-hop';
    const numCls = bad ? 'bad' : h.dual ? 'dual' : h.tableHit;
    let badges = '';
    if (h.mode === 'dual') {
      badges = `<span class="badge badge-dual">双版本</span>
        <span class="badge badge-hit-${h.tableHit}">实际命中${h.tableHit === 'new' ? '新' : '旧'}表</span>`;
    } else if (h.tableHit) {
      badges = `<span class="badge badge-${h.tableHit}">实际命中${h.tableHit === 'new' ? '新' : '旧'}表</span>`;
    }
    const unackedNote = S.unacked[h.node]
      ? `<div class="hop-probe-note">${icon('alert')} 该网关的更新确认已丢失，控制中心以为其状态“未知”；本探针逐跳证实：它实际运行${h.mode === 'dual' ? '双版本，本报文命中' + (h.tableHit === 'new' ? '新' : '旧') + '表' : h.tableHit === 'new' ? '新表' : '旧表'}。</div>`
      : '';

    let detail = '';
    if (h.action === 'loop-repeat') {
      detail = `<div class="hop-grid"><span class="hop-action-bad">${icon('loop')} 再次到达 ${esc(h.node)} —— 转发环路在此闭合</span></div>`;
    } else if (h.action === 'drop-no-route') {
      detail = `<div class="hop-grid">
          <span><span class="k">最长前缀匹配：</span><b style="color:var(--danger)">无命中（no route）</b></span>
          <span class="hop-action-bad">✕ 丢弃：该节点无路可走</span>
        </div>`;
    } else if (h.action === 'drop-bad-next-hop') {
      detail = `<div class="hop-grid"><span class="hop-action-bad">✕ 下一跳 ${esc(h.next)} 不是有效网关</span></div>`;
    } else if (h.action === 'deliver') {
      detail = `<div class="hop-grid">
          <span><span class="k">命中前缀</span><code>${esc(h.matchedPrefix)}</code></span>
          <span><span class="k">下一跳</span><b>EDGE</b> ${h.egress ? '· ' + esc(h.egress) : ''}</span>
          <span class="hop-action-ok">✓ 从此出口交付</span>
        </div>`;
    } else {
      detail = `<div class="hop-grid">
          <span><span class="k">命中前缀</span><code>${esc(h.matchedPrefix)}</code></span>
          <span><span class="k">转发到</span><span class="nh">${esc(h.next)}</span></span>
        </div>`;
    }

    return `<li class="hop">
      <div class="hop-num ${numCls}">${h.index}</div>
      <div class="hop-body ${bad ? 'is-bad' : ''}">
        <div class="hop-title">${esc(h.name || h.node)} <span class="hid">${esc(h.node)}</span> ${bad ? '<span class="badge" style="background:var(--danger-soft);color:var(--danger)">丢弃</span>' : ''} ${badges}</div>
        ${detail}
        ${unackedNote}
      </div>
    </li>`;
  }

  /* ------------------------------- 侧栏 ------------------------------- */

  function renderSide(a) {
    $$('.side-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === S.tab));
    const root = $('#sideContent');
    if (S.tab === 'plan') root.innerHTML = renderPlanTab(a);
    else if (S.tab === 'deploy') root.innerHTML = renderDeployTab(a);
    else root.innerHTML = renderTablesTab();
  }

  function memoryTable(mem) {
    if (!mem) return '';
    const rows = mem.rows.map((r) => `
      <tr class="${r.nodeOk ? '' : 'row-over'}">
        <td>${esc(r.name)}<br/><span style="color:var(--muted);font-family:var(--mono);font-size:11px">${esc(r.node)}</span></td>
        <td>${r.oldMB}</td><td>${r.newMB}</td><td><b>${r.dualMB}</b></td>
        <td>${r.capacityMB}</td>
        <td class="${r.nodeOk ? 'mem-ok' : 'mem-bad'}">${r.nodeOk ? '✓' : '超 ' + r.overflowMB}</td>
      </tr>`).join('');
    const pct = Math.min(100, (mem.totalDual / mem.globalLimitMB) * 100);
    const barCls = mem.globalOk ? 'ok' : 'over';
    return `
      <table class="mem-table">
        <thead><tr><th>网关</th><th>旧表MB</th><th>新表MB</th><th>双表MB</th><th>单机上限</th><th>校验</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div class="mem-total"><span>双表总内存 ${mem.totalDual} MB</span><span class="${mem.globalOk ? 'mem-ok' : 'mem-bad'}">全局上限 ${mem.globalLimitMB} MB · ${mem.globalOk ? '未超限' : '超出 ' + mem.globalOverflowMB + ' MB'}</span></div>
      <div class="mem-bar"><i class="${barCls}" style="width:${mem.globalOk ? pct : 100}%"></i></div>
      <div class="mem-scale"><span>0</span><span>${mem.globalLimitMB} MB</span></div>`;
  }

  function renderPlanTab(a) {
    if (!a || a._error) return `<div class="warn-item"><b>场景错误</b>${esc(a ? a._error.message : '分析失败')}</div>`;

    if (a.verdict === 'invalid-old' || a.verdict === 'invalid-new') {
      const v = a.verdict === 'invalid-old' ? a.purePlanes.old : a.purePlanes.next;
      return `<div class="reject-panel"><div class="reject-stamp">UNSAFE</div>
        <p>${esc(a.headline)}</p>
        <ul>${v.violations.map((x) => `<li>${esc(x.source)} → ${esc(x.destination)}：${esc(x.status)} ${esc(x.at || '')} ${x.cycle ? esc(x.cycle.join('→')) : ''}</li>`).join('')}</ul></div>`;
    }

    if (a.verdict === 'order-only') {
      const steps = a.order.steps.map((s) => `
        <li class="order-step">
          <div class="step-num">${s.order}</div>
          <div class="step-body">
            <b>${esc(s.name)}</b> <span class="hid" style="font-family:var(--mono);color:var(--muted)">${esc(s.node)}</span>
            <div class="step-meta">切换到新表 · 切换后状态经 ${s.checks} 组入口×目的校验，<span class="step-safe">✓ 无环、无黑洞</span></div>
          </div>
        </li>`).join('');
      const warns = (a.firstFlipWarnings || []).map((w) => `
        <li class="warn-item ${w.failure.type === 'blackhole' ? 'blackhole' : ''}">
          <b>若先更新 ${esc(w.name)}（${esc(w.node)}）：</b>${esc(w.failure.text)}
        </li>`).join('');
      return `
        <div class="block">
          <h3>${icon('checkCircle')} 安全更新顺序（共 ${a.order.steps.length} 步，每次只切一台）</h3>
          <ol class="order-steps">${steps}</ol>
          <button class="btn btn-success btn-block btn-lg" data-act="deploy-order">${icon('send')} 按此安全顺序逐步下发</button>
        </div>
        ${warns ? `<div class="block"><h3>${icon('alert')} 顺序为什么重要：错误的“第一步”</h3><ul class="warn-list">${warns}</ul>
          <p class="block-muted" style="margin-top:8px">可在下方「部署 / 确认」中模拟 ACK 丢失，或在拓扑区一键构造“危险首翻状态”后投递测试包。</p></div>` : ''}`;
    }

    // dual-required / rejected-memory
    const rejected = a.verdict === 'rejected-memory';
    const cyc = (a.order.cycles || []).map((c) => `
      <div class="cycle-chain">${c.map((n, i) =>
        (i === c.length - 1 ? `<span>${esc(n)}</span>` : `<span class="cycle-node">${esc(n)}</span>${i < c.length - 1 ? '⇄' : ''}`)).join('')}
        <span style="color:var(--danger)">互相等待对方先更新</span></div>`).join('');
    const edges = (a.order.precedence || []).slice(0, 12).map((e) =>
      `<li><code>${esc(e.from)}</code> 必须先于 <code>${esc(e.to)}</code></li>`).join('');
    const deadlock = (a.order.deadlocks || [])[0];
    const deadlockHtml = deadlock ? `
      <div class="deadlock-box">
        <b>穷举证据（可达的最深入中间态）：</b> 已更新 [${deadlock.updatedNodes.map(esc).join(', ')}]，
        剩余 <span class="dl-pending">[${deadlock.pendingNodes.map(esc).join(', ')}]</span> 无论先切哪台都不安全：
        <ul class="warn-list" style="margin-top:7px">
          ${deadlock.candidates.map((c) => `<li class="warn-item ${c.failure.type === 'blackhole' ? 'blackhole' : ''}"><b>再切 ${esc(c.name)}：</b>${esc(c.failure.text)}</li>`).join('')}
        </ul>
      </div>` : '';

    const phases = (a.dualPlan ? a.dualPlan.phases : []).map((p) => `
      <div class="phase ${rejected ? 'blocked' : ''}">
        <h4>${esc(p.title)}</h4>
        <div class="phase-safety">${icon('shieldCheck')} ${esc(p.safety)}</div>
        <div class="op-chips">${p.operations.map((op) =>
          op.op === 'tag-cutover'
            ? `<span class="op-chip cut">${icon('tag')} ${esc(op.name)}</span>`
            : `<span class="op-chip">${op.order}. ${esc(op.name)} · ${op.op === 'install-dual' ? '装双表' : '删旧表'}</span>`).join('')}
        </div>
      </div>`).join('');

    return `
      ${rejected ? `<div class="reject-panel">
        <div class="reject-stamp">${icon('octagonX')} REJECTED</div>
        <h3 style="margin-bottom:4px">双版本转发内存超上限，已明确拒绝</h3>
        <ul>${(a.rejectReasons || []).map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
        <p class="block-muted" style="margin:8px 0 0">系统不会下发任何切换指令。可调高顶部「双表全局内存上限」，或在场景 JSON 中提升网关 <code>memoryMB</code> / 缩小表体积后重新裁决。</p>
      </div>` : `
      <div class="cycle-box">
        <h3 style="color:#6d28d9">${icon('branch')} 顺序无解：更新依赖成环</h3>
        ${cyc || '<div class="cycle-chain">存在高阶相互依赖（无成对环但状态格不可达）</div>'}
        ${edges ? `<details><summary class="block-muted" style="cursor:pointer">查看 ${a.order.precedence.length} 条成对必要先后约束</summary><ul class="edge-list">${edges}</ul></details>` : ''}
      </div>
      ${deadlockHtml}
      <div class="block" style="margin-top:14px">
        <h3>${icon('cpu')} 双版本内存核算</h3>
        ${memoryTable(a.dualMemory)}
      </div>
      <div class="block">
        <h3>${icon('layers')} 双版本转发方案（make-before-break）</h3>
        ${phases}
        <button class="btn btn-primary btn-block btn-lg" data-act="deploy-dual" style="margin-top:12px">${icon('send')} 模拟阶段①：逐台安装双表（可注入 ACK 丢失）</button>
      </div>`}
      ${rejected ? `<div class="block"><h3>内存明细与被阻断的方案</h3>${memoryTable(a.dualMemory)}${phases}</div>` : ''}
    `;
  }

  function renderDeployTab(a) {
    const lostCount = S.scenario.gateways.filter((g) => S.unacked[g.id]).length;
    const ops = currentOperations(a);
    const ratePct = Math.round(S.loss.rate * 100);
    const logHtml = S.deployLog.length ? `
      <div class="deploy-log">${S.deployLog.map((r) => `
        <div class="deploy-record">
          <span class="dr-name">${esc(r.node)}</span>
          <span class="dr-badge ${r.acked ? 'dr-ack' : 'dr-lost'}">${r.acked ? '✓ ACK 已确认' : '⚠ 确认丢失'}</span>
          <span class="dr-badge ${r.applied ? 'dr-applied' : 'dr-notapplied'}">${r.applied ? '实际已生效' : '实际未生效'}</span>
          <span class="block-muted" style="margin-left:auto">${esc(r.op)}</span>
        </div>`).join('')}</div>` : '';

    const hint = lostCount > 0
      ? `<div class="deploy-hint warn">${icon('alert')} 有 <b>${lostCount}</b> 台网关的更新确认丢失，控制中心无法确定它们实际跑的是哪张表。请到上方拓扑区点击「投递测试包」，探针会逐跳报告实际命中的表版本。</div>`
      : S.deployLog.length
        ? `<div class="deploy-hint info">${icon('checkCircle')} 全部确认已收到，控制中心状态与模拟真相一致。仍可投递测试包观察逐跳命中表。</div>`
        : `<div class="deploy-hint info">${icon('package')} 配置丢失模式后点击下发；确认丢失只会让控制中心“不知情”，网关是否实际生效由“丢失真相”决定。</div>`;

    return `
      <div class="block">
        <h3>${icon('send')} 下发与确认丢失模拟</h3>
        <div class="loss-grid">
          <label class="field">确认丢失模式
            <select data-loss="mode" ${S.deploying ? 'disabled' : ''}>
              <option value="none" ${S.loss.mode === 'none' ? 'selected' : ''}>不丢失（全部 ACK）</option>
              <option value="random" ${S.loss.mode === 'random' ? 'selected' : ''}>随机丢失确认</option>
              <option value="all" ${S.loss.mode === 'all' ? 'selected' : ''}>全部确认丢失</option>
            </select>
          </label>
          <label class="field">丢失后的“真相”
            <select data-loss="reality" ${S.deploying ? 'disabled' : ''}>
              <option value="applied" ${S.loss.reality === 'applied' ? 'selected' : ''}>确认在回程丢失：实际均已生效</option>
              <option value="random" ${S.loss.reality === 'random' ? 'selected' : ''}>随机：部分实际生效 / 部分请求丢失</option>
              <option value="dropped" ${S.loss.reality === 'dropped' ? 'selected' : ''}>请求丢失：实际均未生效</option>
            </select>
          </label>
        </div>
        ${S.loss.mode === 'random' ? `
          <label class="field" style="margin-bottom:10px">确认丢失概率 <b id="lossRateVal">${ratePct}%</b>
            <span class="rate-row"><input type="range" min="0" max="100" value="${ratePct}" data-loss-rate ${S.deploying ? 'disabled' : ''}/>
            <button class="chip-btn" data-act="reseed" ${S.deploying ? 'disabled' : ''}>${icon('shuffle')} 换一批</button></span>
          </label>` : ''}
        <button class="btn ${a && a.verdict === 'rejected-memory' ? 'btn-danger' : 'btn-primary'} btn-block btn-lg"
          data-act="run-deploy" ${S.deploying || !ops.length || (a && a.verdict === 'rejected-memory') ? 'disabled' : ''}>
          ${S.deploying ? '下发中…' : a && a.verdict === 'rejected-memory' ? icon('ban') + ' 方案被内存裁决拒绝，禁止下发' : icon('send') + ` 开始下发（${ops.length} 个操作）`}
        </button>
        ${hint}
        ${logHtml}
      </div>
      <div class="block">
        <h3>网关实际版本（模拟真相 · 可手动故障注入）</h3>
        <div class="actual-editor">
          ${S.scenario.gateways.map((g) => `
            <div class="actual-row">
              <span class="ar-name">${esc(g.name)} <span class="hid" style="font-family:var(--mono);color:var(--muted)">${esc(g.id)}</span></span>
              <span style="display:flex;align-items:center;gap:9px">
                <span class="ar-status ${S.unacked[g.id] ? 'unknown' : 'known'}">${S.unacked[g.id] ? '控制中心:未知' : S.confirmed[g.id] === 'ack' ? '控制中心:已确认' : '控制中心:旧表'}</span>
                <span class="seg">
                  <button class="${actualOf(g.id) === 'old' ? 'on-old' : ''}" data-act="set-actual" data-node="${esc(g.id)}" data-ver="old">旧</button>
                  <button class="${actualOf(g.id) === 'new' ? 'on-new' : ''}" data-act="set-actual" data-node="${esc(g.id)}" data-ver="new">新</button>
                  <button class="${actualOf(g.id) === 'dual' ? 'on-dual' : ''}" data-act="set-actual" data-node="${esc(g.id)}" data-ver="dual">双</button>
                </span>
              </span>
            </div>`).join('')}
        </div>
      </div>`;
  }

  function currentOperations(a) {
    a = a || getAnalysis();
    if (!a) return [];
    if (a.verdict === 'order-only' && a.order && a.order.steps) {
      return a.order.steps.map((s) => ({ node: s.node, op: 'switch-new' }));
    }
    if (a.dualPlan) {
      return a.dualPlan.phases[0].operations
        .filter((op) => op.node)
        .map((op) => ({ node: op.node, op: 'install-dual' }));
    }
    return [];
  }

  function renderTablesTab() {
    const g = S.scenario.gateways.find((x) => x.id === S.selectedNode) || S.scenario.gateways[0];
    const pills = S.scenario.gateways.map((x) =>
      `<button class="node-pill ${x.id === g.id ? 'active' : ''}" data-act="select-node-tab" data-node="${esc(x.id)}">${esc(x.name)}</button>`).join('');
    return `
      <div class="node-pills">${pills}</div>
      <div class="node-meta">
        <span>编号 <code>${esc(g.id)}</code></span>
        <span>单机内存上限 <b>${g.memoryMB}</b> MB</span>
        <span>${g.ingress ? '类型：入口网关（安全校验起点）' : '类型：中转/出口网关'}</span>
      </div>
      <div class="ftable-wrap">${ftableHtml('old', g.old)}${ftableHtml('new', g.new)}</div>`;
  }

  function ftableHtml(ver, table) {
    const rules = (table && table.rules) || [];
    const rows = rules.length
      ? rules.map((r) => `
        <tr>
          <td class="pref">${esc(r.prefix)}</td>
          <td class="nh">${r.next === 'EDGE' ? 'EDGE ' + (r.egress ? '· ' + esc(r.egress) : '') : '→ ' + esc(r.next)}</td>
        </tr>`).join('')
      : `<tr><td colspan="2" class="empty">（无任何规则 —— 命中该表的包将因 no-route 被丢弃）</td></tr>`;
    return `<div class="ftable ${ver}">
      <header><span>${ver === 'old' ? '旧转发表' : '新转发表'}</span><span>${table.sizeMB || '—'} MB · ${rules.length} 条</span></header>
      <table><tbody>${rows}</tbody></table>
    </div>`;
  }

  /* ------------------------------- 部署动作 ------------------------------- */

  async function runDeploy() {
    if (S.deploying) return;
    const a = getAnalysis();
    const ops = currentOperations(a);
    if (a && a.verdict === 'rejected-memory') { toast('方案已被内存裁决拒绝，禁止下发', 'err'); return; }
    if (!ops.length) { toast('当前裁决没有可执行的下发操作', 'err'); return; }

    // 序列假设从全旧开始
    S.scenario.gateways.forEach((g) => (S.actual[g.id] = 'old'));
    S.unacked = {};
    S.confirmed = {};
    S.deployLog = [];
    S.trace = null;
    S.deploying = true;
    S.tab = 'deploy';
    renderAll();

    const outcome = core.simulateDeploy(ops, S.loss, S.loss.reality);
    for (const rec of outcome.records) {
      await wait(420);
      if (rec.applied && rec.node) {
        S.actual[rec.node] = rec.op === 'install-dual' ? 'dual' : 'new';
      }
      if (rec.acked) S.confirmed[rec.node] = 'ack';
      else { S.confirmed[rec.node] = 'lost'; S.unacked[rec.node] = true; }
      S.deployLog.push(rec);
      renderTopology();
      renderActualBar();
      patchDeployLog();
    }
    S.deploying = false;
    renderSide(getAnalysis());
    renderActualBar();
    const lost = outcome.records.filter((r) => !r.acked).length;
    toast(lost ? `下发完成：${lost} 个确认丢失，请投递测试包核实真相` : '下发完成：全部确认正常', lost ? 'err' : 'ok');
    sendProbe(true);
  }

  function patchDeployLog() {
    // 增量阶段只刷新侧栏中的日志与按钮禁用态，避免输入焦点跳动
    const a = getAnalysis();
    const root = $('#sideContent');
    if (S.tab !== 'deploy') { renderSide(a); return; }
    const log = root.querySelector('.deploy-log');
    const recordsHtml = S.deployLog.map((r) => `
      <div class="deploy-record">
        <span class="dr-name">${esc(r.node)}</span>
        <span class="dr-badge ${r.acked ? 'dr-ack' : 'dr-lost'}">${r.acked ? '✓ ACK 已确认' : '⚠ 确认丢失'}</span>
        <span class="dr-badge ${r.applied ? 'dr-applied' : 'dr-notapplied'}">${r.applied ? '实际已生效' : '实际未生效'}</span>
        <span class="block-muted" style="margin-left:auto">${esc(r.op)}</span>
      </div>`).join('');
    if (log) log.innerHTML = recordsHtml;
    else {
      const wrap = document.createElement('div');
      wrap.className = 'deploy-log';
      wrap.innerHTML = recordsHtml;
      const btn = root.querySelector('[data-act="run-deploy"]');
      if (btn && btn.parentElement) btn.parentElement.insertBefore(wrap, btn.nextSibling);
    }
  }

  /* ------------------------------- 预设状态 ------------------------------- */

  function applyPreset(kind) {
    const a = getAnalysis();
    S.unacked = {};
    S.confirmed = {};
    const ids = S.scenario.gateways.map((g) => g.id);
    if (kind === 'all-old') ids.forEach((id) => (S.actual[id] = 'old'));
    if (kind === 'all-new') ids.forEach((id) => (S.actual[id] = 'new'));
    if (kind === 'all-dual') ids.forEach((id) => (S.actual[id] = 'dual'));
    if (kind === 'random-mixed') ids.forEach((id) => (S.actual[id] = Math.random() < 0.5 ? 'new' : 'old'));
    if (kind === 'safe-mid') {
      ids.forEach((id) => (S.actual[id] = 'old'));
      if (a && a.verdict === 'order-only' && a.order.steps.length) {
        const k = Math.max(0, Math.floor(a.order.steps.length / 2) - 1);
        const mask = a.order.steps[k].mask;
        ids.forEach((id, i) => { if ((mask >> i) & 1) S.actual[id] = 'new'; });
      } else {
        ids.forEach((id) => (S.actual[id] = 'dual'));
      }
    }
    if (kind === 'danger') {
      ids.forEach((id) => (S.actual[id] = 'old'));
      const w = a && a.firstFlipWarnings && a.firstFlipWarnings[0];
      const node = w ? w.node : ids[0];
      S.actual[node] = 'new';
      toast(`已构造危险状态：仅先切换 ${node}，投递测试包查看${w ? '（' + w.failure.type + '）' : ''}`, 'err');
    }
    renderActualBar();
    renderTopology();
    sendProbe(true);
  }

  /* ------------------------------ JSON Modal ------------------------------ */

  function openJson() {
    $('#jsonEditor').value = JSON.stringify(S.scenario, null, 2);
    $('#jsonError').classList.add('hidden');
    $('#jsonModal').classList.remove('hidden');
  }
  function applyJson() {
    let obj;
    try {
      obj = JSON.parse($('#jsonEditor').value);
    } catch (e) {
      const box = $('#jsonError');
      box.textContent = 'JSON 解析失败：' + e.message;
      box.classList.remove('hidden');
      return;
    }
    try {
      core.analyzeScenario(obj); // 校验
    } catch (e) {
      const box = $('#jsonError');
      box.textContent = e.message;
      box.classList.remove('hidden');
      return;
    }
    $('#jsonModal').classList.add('hidden');
    loadScenarioObject(obj);
    toast('场景已应用并完成裁决', 'ok');
  }

  /* -------------------------------- 渲染总入口 -------------------------------- */

  function renderAll() {
    renderScenarioTabs();
    const a = getAnalysis();
    renderVerdict(a);
    renderTopology();
    renderActualBar();
    renderSide(a);
    renderTrace();
  }

  /* -------------------------------- 事件绑定 -------------------------------- */

  document.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    if (act === 'select-scenario') return loadScenario(el.dataset.id);
    if (act === 'switch-tab') { S.tab = el.dataset.tab; return renderSide(getAnalysis()); }
    if (act === 'select-node' || act === 'select-node-tab') {
      S.selectedNode = el.dataset.node;
      if (act === 'select-node') S.tab = 'tables';
      renderTopology();
      renderSide(getAnalysis());
      return;
    }
    if (act === 'set-actual') {
      S.actual[el.dataset.node] = el.dataset.ver;
      renderActualBar(); renderTopology(); renderSide(getAnalysis());
      sendProbe(true);
      return;
    }
    if (act === 'send-probe') return sendProbe(false);
    if (act === 'preset') return applyPreset(el.dataset.preset);
    if (act === 'deploy-order' || act === 'deploy-dual' || act === 'run-deploy') return runDeploy();
    if (act === 'reseed') { S.loss.seed = (Math.random() * 1e9) | 0; return renderSide(getAnalysis()); }
    if (act === 'open-json') return openJson();
    if (act === 'close-json') return $('#jsonModal').classList.add('hidden');
    if (act === 'apply-json') return applyJson();
    if (act === 'reset-scenario') return loadScenario(S.scenarioId.startsWith('custom') ? BUILTIN[0].id : S.scenarioId);
  });

  document.addEventListener('change', (ev) => {
    const el = ev.target;
    if (el.id === 'capInput') {
      S.limit = Math.max(64, Number(el.value) || 64);
      $('#capRange').value = Math.min(4096, Math.max(128, S.limit));
      const a = getAnalysis(); renderVerdict(a); renderSide(a);
      return;
    }
    if (el.id === 'capRange') {
      S.limit = Number(el.value);
      $('#capInput').value = S.limit;
      const a = getAnalysis(); renderVerdict(a); renderSide(a);
      return;
    }
    if (el.dataset && el.dataset.loss === 'mode') { S.loss.mode = el.value; return renderSide(getAnalysis()); }
    if (el.dataset && el.dataset.loss === 'reality') { S.loss.reality = el.value; return; }
    if (el.id === 'probeSource' || el.id === 'probeTag') { sendProbe(true); }
  });

  document.addEventListener('input', (ev) => {
    const el = ev.target;
    if (el.dataset && el.dataset.lossRate !== undefined) {
      S.loss.rate = Number(el.value) / 100;
      const label = $('#lossRateVal');
      if (label) label.textContent = el.value + '%';
    }
    if (el.id === 'capRange') {
      S.limit = Number(el.value);
      $('#capInput').value = S.limit;
      const a = getAnalysis(); renderVerdict(a); renderSide(a);
    }
  });

  $('#probeDst').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendProbe(false); });
  $('#jsonModal').addEventListener('click', (e) => { if (e.target.id === 'jsonModal') $('#jsonModal').classList.add('hidden'); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#jsonModal').classList.add('hidden'); });

  /* -------------------------------- API 健康检查 -------------------------------- */

  fetch('/api/health').then((r) => r.json()).then(() => {
    $('#apiDot').className = 'dot dot-ok';
    $('#apiText').textContent = 'API 在线 · 判定引擎就绪';
  }).catch(() => {
    $('#apiDot').className = 'dot dot-warn';
    $('#apiText').textContent = '静态模式 · 内置判定引擎就绪';
  });

  if (!window.AppBundle) {
    $('#apiDot').className = 'dot dot-err';
    $('#apiText').textContent = '判定引擎加载失败：请先运行 npm run build';
  } else {
    initProbeControls();
    // 支持深链：?scenario=&tab=&preset=&cap=&tag=&dst=&source=&unacked=all|g1,g2
    const q = new URLSearchParams(location.search);
    const qs = q.get('scenario');
    if (qs && BUILTIN.some((s) => s.id === qs)) loadScenario(qs);
    if (q.get('cap')) {
      S.limit = Number(q.get('cap'));
      $('#capInput').value = S.limit;
      $('#capRange').value = Math.min(4096, Math.max(128, S.limit));
    }
    if (q.get('tab')) S.tab = q.get('tab');
    if (q.get('source')) $('#probeSource').value = q.get('source');
    if (q.get('dst')) $('#probeDst').value = q.get('dst');
    if (q.get('tag')) $('#probeTag').value = q.get('tag');
    renderAll();
    const preset = q.get('preset');
    if (preset) {
      setTimeout(() => {
        applyPreset(preset);
        if (q.get('unacked')) {
          const list = q.get('unacked');
          S.scenario.gateways.forEach((g) => {
            S.unacked[g.id] = list === 'all' || list.split(',').map((x) => x.trim()).includes(g.id);
          });
          renderAll();
          sendProbe(true);
        }
      }, 250);
    } else {
      setTimeout(() => sendProbe(true), 250);
    }
  }
})();
