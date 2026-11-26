'use strict';

/* 零依赖自测：node scripts/selftest.js */

const assert = require('assert');
const core = require('../src/core');
const { scenarios } = require('../src/scenarios');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}`);
    console.error(e);
    process.exitCode = 1;
  }
}

console.log('IP / LPM:');
test('ipToInt 与最长前缀匹配', () => {
  const t = core.compileScenario({
    gateways: [
      {
        id: 'a',
        old: {
          rules: [
            { prefix: '10.0.0.0/8', next: 'EDGE' },
            { prefix: '10.1.2.0/24', next: 'EDGE' },
          ],
        },
        new: { rules: [{ prefix: 'default', next: 'EDGE' }] },
      },
    ],
    destinations: ['10.1.2.3'],
  });
  const gw = t.byId.get('a');
  assert.strictEqual(core.lpm(gw.old, core.ipToInt('10.1.2.99')).prefix, '10.1.2.0/24');
  assert.strictEqual(core.lpm(gw.old, core.ipToInt('10.2.2.99')).prefix, '10.0.0.0/8');
  assert.strictEqual(core.lpm(gw.old, core.ipToInt('192.168.1.1')), null);
  assert.strictEqual(core.lpm(gw.new, core.ipToInt('8.8.8.8')).prefix, '0.0.0.0/0');
});

console.log('场景判定:');
const byId = Object.fromEntries(scenarios.map((s) => [s.id, s]));
const r1 = core.analyzeScenario(byId['egress-order']);
const r2 = core.analyzeScenario(byId['dual-cycle']);
const r3 = core.analyzeScenario(byId['memory-reject']);
const r4 = core.analyzeScenario(byId['blackhole-order']);

test('场景1 判定为仅顺序可解，且 g1 先于 g2', () => {
  assert.strictEqual(r1.verdict, 'order-only');
  assert.deepStrictEqual(r1.order.order.slice(0, 2), ['g1', 'g2']);
  const pos = (x) => r1.order.order.indexOf(x);
  assert.ok(pos('g1') < pos('g2'));
});

test('场景1 错误地先切 g2 会被识别为 g1<->g2 环路', () => {
  const w = r1.firstFlipWarnings.find((x) => x.node === 'g2');
  assert.ok(w);
  assert.strictEqual(w.failure.type, 'loop');
  assert.ok(w.failure.cycle.includes('g1') && w.failure.cycle.includes('g2'));
});

test('场景1 给出的顺序中每个前缀状态都安全', () => {
  const cs = core.compileScenario(byId['egress-order']);
  const safety = core.makeMaskSafety(cs);
  for (const step of r1.order.steps) assert.ok(safety(step.mask).safe);
});

test('场景2 顺序无解，依赖图存在 g1/g2 环', () => {
  assert.strictEqual(r2.verdict, 'dual-required');
  assert.strictEqual(r2.order.feasible, false);
  assert.ok(r2.order.cycles.some((c) => c.includes('g1') && c.includes('g2')));
  assert.ok(r2.dualMemory.feasible);
  assert.strictEqual(r2.dualPlan.phases.length, 3);
});

test('场景3 因双表超内存被明确拒绝', () => {
  assert.strictEqual(r3.verdict, 'rejected-memory');
  assert.ok(r3.rejectReasons.length >= 1);
  assert.ok(r3.dualMemory.totalDual > r3.dualMemory.globalLimitMB);
});

test('场景3 调高全局内存上限后可转为双版本可行', () => {
  const r = core.analyzeScenario(byId['memory-reject'], { memoryLimitMB: 4096 });
  assert.strictEqual(r.verdict, 'dual-required');
  assert.strictEqual(r.dualMemory.feasible, true);
});

test('场景3 调低单台容量会产生节点级拒绝理由', () => {
  const cloned = JSON.parse(JSON.stringify(byId['memory-reject']));
  cloned.gateways[0].memoryMB = 16;
  const r = core.analyzeScenario(cloned, { memoryLimitMB: 4096 });
  assert.strictEqual(r.verdict, 'rejected-memory');
  assert.ok(r.dualMemory.nodeViolations.some((v) => v.node === 'g1'));
});

test('场景4 顺序可解且 g3（新出口）必须第一', () => {
  assert.strictEqual(r4.verdict, 'order-only');
  assert.strictEqual(r4.order.order[0], 'g3');
});

test('场景4 先切 g1/g2 的首翻告警是 g3 黑洞', () => {
  for (const n of ['g1', 'g2']) {
    const w = r4.firstFlipWarnings.find((x) => x.node === n);
    assert.ok(w, n);
    assert.strictEqual(w.failure.type, 'blackhole');
    assert.strictEqual(w.failure.at, 'g3');
  }
});

console.log('逐跳探针:');
test('全旧平面沿预期路径交付，且每跳报告 old', () => {
  const res = core.tracePacket(byId['egress-order'], {}, { source: 'g5', dst: '10.10.0.10' });
  assert.strictEqual(res.status, 'delivered');
  assert.deepStrictEqual(res.hops.map((h) => h.node), ['g5', 'g3', 'g1', 'g2']);
  assert.ok(res.hops.every((h) => h.tableHit === 'old'));
});

test('混合态 g2=new 被探针抓到环路与每跳表版本', () => {
  const res = core.tracePacket(byId['egress-order'], { g2: 'new' }, { source: 'g1', dst: '10.10.0.10' });
  assert.strictEqual(res.status, 'loop');
  assert.strictEqual(res.hops[1].tableHit, 'new');
  assert.strictEqual(res.hops[0].tableHit, 'old');
});

test('黑洞探针报告无匹配前缀的网关节点', () => {
  const res = core.tracePacket(byId['blackhole-order'], { g1: 'new' }, { source: 'g4', dst: '10.30.0.10' });
  assert.strictEqual(res.status, 'blackhole');
  assert.strictEqual(res.at, 'g3');
  assert.strictEqual(res.hops[2].matchedPrefix, null);
});

test('双表模式下 tag 决定命中哪张表，两个平面均交付', () => {
  const dual = { g1: 'dual', g2: 'dual', g3: 'dual', g4: 'dual', g5: 'dual' };
  const aNew = core.tracePacket(byId['dual-cycle'], dual, { source: 'g3', dst: '10.1.0.10', tag: 'new' });
  assert.strictEqual(aNew.status, 'delivered');
  assert.ok(aNew.hops.every((h) => h.tableHit === 'new'));
  const bOld = core.tracePacket(byId['dual-cycle'], dual, { source: 'g4', dst: '10.2.0.20', tag: 'old' });
  assert.strictEqual(bOld.status, 'delivered');
  assert.ok(bOld.hops.every((h) => h.tableHit === 'old'));
  assert.ok(aNew.hops.every((h) => h.mode === 'dual'));
});

console.log('部署确认模拟:');
test('all + applied：确认全丢但实际全部生效', () => {
  const ops = ['g1', 'g2'].map((n) => ({ node: n, op: 'switch-new' }));
  const d = core.simulateDeploy(ops, { mode: 'all' }, 'applied');
  assert.ok(d.records.every((r) => r.acked === false && r.applied === true));
  assert.deepStrictEqual(d.actual, { g1: 'new', g2: 'new' });
});

test('all + dropped：确认全丢且实际未生效', () => {
  const ops = ['g1'].map((n) => ({ node: n, op: 'switch-new' }));
  const d = core.simulateDeploy(ops, { mode: 'all' }, 'dropped');
  assert.deepStrictEqual(d.actual, {});
});

test('random + seed：结果可复现', () => {
  const ops = Array.from({ length: 5 }, (_, i) => ({ node: 'g' + i, op: 'switch-new' }));
  const a = core.simulateDeploy(ops, { mode: 'random', rate: 0.5, seed: 42 }, 'random');
  const b = core.simulateDeploy(ops, { mode: 'random', rate: 0.5, seed: 42 }, 'random');
  assert.deepStrictEqual(a, b);
});

console.log('输入校验:');
test('未知下一跳抛出 ScenarioError', () => {
  assert.throws(() => core.analyzeScenario({
    gateways: [{ id: 'a', old: { rules: [{ prefix: '0.0.0.0/0', next: 'ghost' }] }, new: { rules: [] } }],
    destinations: ['8.8.8.8'],
  }), core.ScenarioError);
});

console.log(`\n${process.exitCode ? '有失败用例' : `全部 ${passed} 组测试通过`}`);
