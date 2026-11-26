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
