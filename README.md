# 网关转发表安全切换台

几台模拟网关要从旧转发表迁移到新转发表。本应用对“先逐台更新、还是启用双版本转发、还是因内存不足拒绝”给出**可验证的裁决**，并提供一个探针台：在更新确认（ACK）丢失后投递测试包，逐跳显示该跳实际命中了哪张表，同时诊断环路与黑洞。

零第三方运行时依赖，Node.js ≥ 18 即可运行；核心逻辑前后端同构（同一份 `src/core.js` 跑在 Node 与浏览器里）。

---

## 快速开始

```bash
npm start          # prestart 会先构建浏览器 bundle，然后 node server.js
```

打开 <http://localhost:3000>。

- 主端口：`PORT` 环境变量，默认 `3000`。
- 服务还会尝试在 `8000 / 8080 / 5173` 上提供同一份应用，端口被占用则静默跳过，方便不同预览约定。
- `HOST` 默认 `0.0.0.0`。
- 不需要 `npm install`（没有 dependencies）。

也可以用任意静态服务器直接托管 `public/`，或从仓库根目录起静态服务（根 `index.html` 会跳转到 `public/`）。此时页面使用浏览器内置的同构判定引擎（`public/vendor/app-bundle.js`），仅 `/api/health` 不可用，顶栏会显示“静态模式 · 内置判定引擎就绪”，全部分析与探针功能仍可运行。

```bash
npm run selftest   # 18 组核心断言：LPM、四场景裁决、逐掩码安全、环/黑洞、双表、部署确定性等
npm run build      # 重新把 src/core.js + src/scenarios.js 打包为 public/vendor/app-bundle.js
```

> 修改 `src/core.js` 或 `src/scenarios.js` 后需要 `npm run build`（`npm start` 的 `prestart` 会自动执行）。

---

## 四个内置场景（覆盖需求的全部分支）

| 场景 | 裁决 | 看点 |
| --- | --- | --- |
| **① 出口迁移 · 顺序可解** `egress-order` | `order-only` | 存在唯一安全顺序 g1→g2→g3→g4→g5；若先把 g2 切到新表，g1↔g2 立即成环。 |
| **② 双向迁移 · 顺序无解需双表** `dual-cycle` | `dual-required` | 业务 A 要求 g1 先于 g2，业务 B 反向要求 g2 先于 g1；状态格仅 8/32 可达，附循环依赖证据。双表总内存 548 MB ≤ 1024 MB，给出 make-before-break 三阶段方案。 |
| **③ 大表内存不足 · 明确拒绝** `memory-reject` | `rejected-memory` | 6 台网关双表共需 1932 MB > 全局上限 1024 MB（且有单机容量校验）。显示 REJECTED 印章与原因，**不下发任何切换指令**；把顶部上限调到 4096 MB 后裁决实时翻转为双表可行。 |
| **④ 新出口未就绪 · 黑洞陷阱** `blackhole-order` | `order-only` | g3 的旧表没有目的网段路由；先切 g1/g2 会把包送进仍是旧表的 g3，`no-route` 黑洞。安全顺序 g3→g1→g2→g4。 |

---

## 网页使用指南

1. **看裁决**：顶部彩色横幅给出 `order-only`（仅靠顺序）/ `dual-required`（启用双版本）/ `rejected-memory`（内存拒绝），右侧统计搜索的安全状态数（如 `24/32`）。
2. **看证据**：右侧「① 切换裁决」页列出
   - 安全更新顺序的每一步（每步都经“入口 × 目的”校验）；
   - 错误第一步会造成的环路 / 黑洞警告；
   - 顺序无解时的依赖环、成对先后约束、可达最深入中间态（死锁前沿）证据；
   - 双版本内存核算（旧表 MB + 新表 MB + 双表开销，对全局上限与单机容量）；
   - 三阶段双表方案：逐台安装双表 → 入口打 `new` 标记整体切新平面 → 逐台删旧表。
3. **ACK 丢失演练**：右侧「② 部署 / 确认」选择丢失模式（不丢失 / 全部丢失 / 随机 / 指定节点，随机模式带可复现 seed）与“丢失后的真相”（实际均已生效 / 实际被丢弃 / 随机），点击下发。每条操作区分：
   - **控制中心是否收到 ACK**（`acked`）；
   - **模拟真相是否生效**（`applied`）。
   全部 ACK 丢失但“实际均已生效”时，控制中心把这些网关标为“未知”，拓扑出现橙色脉冲环与 `ACK丢失` 标记。
4. **投递测试包核实真相**：左下探针面板选入口、目的 IP、版本标记（`old` = untagged/old，`new` = tag=new），点「投递测试包」。
   - 拓扑上有动态包沿路径移动，并标注访问序号；
   - 逐跳时间线显示该跳状态模式（`old` / `new` / `dual`）与**实际命中的表**（“实际命中旧表 / 新表”徽章）、命中前缀（真实最长前缀匹配 LPM）、下一跳与动作；
   - 双表节点会额外显示 `dual`，并按报文 tag 决定实际选 old 还是 new；
   - 环路：报告重复网关与 cycle（如 `g1 → g2 → g1`）；
   - 黑洞：区分 `no-route`（无匹配前缀）与未知/不可达下一跳；
   - 对 ACK 丢失节点给出琥珀色“确认已丢失、探针逐跳证实实际运行某表”的核实结论。
5. **一键构造实际状态**：全部旧表 / 安全中间态 / 危险首翻状态 / 全部双版本 / 全部新表 / 随机混合，方便不跑部署直接用探针观察。
6. **转发表页**：「转发表」Tab 可逐网关查看旧/新 FIB、表体积与单机内存；无任何路由的表会有红色提示。
7. **编辑场景 JSON**：顶栏可直接改场景并立即重新裁决；非法 JSON / 非法下一跳会返回明确的中文错误。

### 深链参数

```
/?scenario=dual-cycle        # egress-order | dual-cycle | memory-reject | blackhole-order
 &tab=deploy                 # plan | deploy | tables
 &preset=danger              # all-old | all-new | all-dual | safe-mid | danger | random-mixed
 &cap=4096                   # 覆盖双表全局内存上限 MB
 &source=g1&dst=10.1.0.10&tag=new
 &unacked=all                # all 或逗号分隔的网关 id，如 g1,g2
```

示例：<http://localhost:3000/?scenario=blackhole-order&preset=danger> 直接看到先切 g1 后在 g3 黑洞的逐跳证据。

---

## 裁决与转发模型

- **真实表语义**：每条 FIB 是 CIDR 前缀 → 下一跳/出口，按最长前缀匹配；支持 `EDGE` 出口交付与丢弃动作。
- **安全定义**：从所有入口网关 × 场景内所有受监测目的逐路径行走，全部到达 `EDGE` 才算该状态安全；重复访问网关判为环路（给出 cycle），无匹配前缀或未知下一跳判为黑洞，并设 TTL 兜底。
- **顺序搜索**：把每台网关抽象为 0（旧）/1（新）一位，状态格共 2^n；用位掩码 + BFS 穷举“每次仅一台 0→1、且新状态必须安全”的单调翻转，`Int32Array` parent 重建确切步骤。不存在路径才判顺序无解。
- **无解证据**：推导成对必要先后约束（不存在任何安全状态满足 a 新 b 旧 ⇒ b 必须先于 a），DFS 三色法检测依赖环；再用 BFS 可达集合构造“可达的最深入中间态”，列出剩余节点无论先切哪台分别导致的环/黑洞证据。
- **双版本**：仅在顺序无解时启用。旧/新两个纯版本平面分别等价于已验证安全的全旧/全新状态；make-before-break 三阶段保证安装双表阶段走旧表、入口打标后走新平面。
- **内存硬门槛**：每网关 `old.sizeMB + new.sizeMB + dualOverheadMB`（或表项推导体积）对该机 `memoryMB` 校验单机容量；总和对场景 `memoryLimitMB`（可用 `cap` / `memoryLimitMB` 覆盖）校验全局上限。任一不过即 `rejected-memory`，只返回原因与被阻断的方案，前端不提供下发按钮。

---

## JSON API

服务为零依赖 Node `http` 实现，所有接口返回 JSON，非法场景返回 `400 { "error": "..." }`。

### `GET /api/health`

### `GET /api/scenarios` · `GET /api/scenarios/:id`

### `POST /api/analyze`

请求体为 `{ "scenario": <场景对象>, "memoryLimitMB": 4096 }`，也接受**裸场景对象**；全局上限还可用查询参数 `?limit=4096` 覆盖。

```bash
# 用内置场景分析（GET 出来的场景对象可直接作为裸 scenario 回传）
curl -s localhost:3000/api/scenarios/memory-reject \
  | curl -s -X POST 'localhost:3000/api/analyze?limit=4096' \
      -H 'Content-Type: application/json' --data-binary @-
```

返回 `verdict`（`order-only` | `dual-required` | `rejected-memory`）、`order.steps`、`order.cycles`、`order.deadlocks`、`firstFlipWarnings`、`dualMemory`、`dualPlan`、`rejectReasons` 等。

### `POST /api/trace`

```bash
curl -s localhost:3000/api/trace -H 'Content-Type: application/json' -d '{
  "scenarioId": "dual-cycle",
  "state": {"g1": "dual", "g2": "dual", "g3": "dual", "g4": "dual", "g5": "dual"},
  "packet": {"source": "g1", "dst": "10.1.0.10", "tag": "old"}
}'
```

`state` 形如 `{ "g1": "old" | "new" | "dual" }`（缺省 `old`，也接受 `{ "mode": "dual" }`）。返回 `status`（`delivered` | `loop` | `blackhole`）、`hops[]`（含 `mode / tableHit / matchedPrefix / next / action`）、`cycle`、`at` 等。

### `POST /api/deploy`

```bash
curl -s localhost:3000/api/deploy -H 'Content-Type: application/json' -d '{
  "operations": [{"node":"g1","op":"switch-new"}, {"node":"g2","op":"switch-new"}],
  "loss": {"mode": "random", "rate": 0.5, "seed": 42},
  "reality": "applied"
}'
```

`loss.mode`：`none | all | random | manual`（manual 时给 `lostNodes`）；`reality`：`applied | dropped | random`。随机数由 mulberry32(seed) 生成，结果可复现。返回每条操作的 `acked / applied / confirmation` 与汇总后的 `actual` 状态。

---

## 目录结构

```
server.js                 零依赖 HTTP 服务：API + 静态托管 + 多端口
src/core.js               同构核心：CIDR/LPM、编译、路径行走、顺序 BFS、双表内存、部署模拟
src/scenarios.js          四个内置场景（拓扑坐标、FIB、内存、入口、目的）
scripts/build-browser.js  把 core/scenarios 打包成浏览器 UMD 风格 window.AppBundle
scripts/selftest.js       18 组 node 断言
public/
  index.html              页面骨架
  app.js                  全部交互与渲染（约 900 行，原生 JS）
  styles.css              NOC 风格浅色主题与响应式布局
  vendor/app-bundle.js    构建产物：浏览器端同构核心
  fonts/app-cjk.woff2     按界面用字子集化的自托管中文字体（极简 Linux 环境兜底）
index.html                仓库根兼容入口（跳转到 public/）
```

## 设计说明

- **同构双引擎**：浏览器加载 `app-bundle.js` 后所有分析/探针默认本地即时计算，不依赖后端在线；Node API 只是同一核心的 HTTP 包装，便于脚本化评测。
- **中文字体子集**：为没有系统 CJK 字体的极简评测浏览器准备，字符集从当前源码收集后对 WQY ZenHei 子集化（约 78 KB）。若新增中文文案，可用 `fonttools` 重新收集源码字符生成，或依赖系统 CJK 字体回退。
