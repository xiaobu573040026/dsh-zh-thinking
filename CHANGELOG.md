# Changelog

遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号用 [SemVer](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### Planned
- 下一阶段候选：M1 落盘截断（要改 block-end chunk 结构，需真机验证渲染）、判定阈值自适应、
  P15 位置/通道 A/B（section-only vs assemble 固定 vs assemble step 变体）

## [0.13.3] — 2026-12-13 · 🔒 归档

### Changed（归档，无代码变更）

本仓库于 2026-12-13 **归档为只读**，停止维护。本版只做归档声明，运行时代码与 v0.13.2 完全一致（`lib/`、`bin/` SHA256 未变）。

- README 顶部加 `[!WARNING]` 归档横幅：归档日期、最后版本、只读、停止维护、以及「准确率代价从未测量」的警告。
- 新增 `ARCHIVE.md`：归档原因、已验证清单（6 项，全部可复跑）、未验证清单（含准确率代价与 D3）、怎么 fork 继续用、什么情况下值得重启。
- package.json 版本 → `0.13.3`，description 改为 `ARCHIVED 2026-12-13 (no longer maintained).…`。
- 仓库切到 **Archived** 状态：issue / PR / push 全部只读。

### Tested

- 归档前最后一次回归：`node --test test/*.test.mjs` → **201 / pass 201 / fail 0 / todo 0**（与 v0.13.2 相同，证明本版没碰代码）。
## [0.13.2] — 2026-12-13

### Fixed（终审发现并修复的 6 个问题）

终审不是走过场，逐项查出并修掉：

1. **`doctor` 的「段名命中」不是可靠判据**（最严重）：`zh-thinking:language` 只出现在代码与对话内容里，请求的 system 文本只含段的 `text`、不含段名。拿它当主指标会把「被对话内容污染」误判成到达。现在主判据改为段文本里的两个特征串（`dsh-zh-thinking 会抽样校验` / `正确的开头长这样`），段名降级为「参考，不作为判据」。
2. **`doctor` 拿历史会话下结论会误报**：`--all` 扫到 v0.9.x 时代的旧会话（当然没有 v0.10.0 的 few-shot），结论就变成「用的是旧版文本」。现在结论只针对最新一个会话，历史会话单独标注。
3. **`doctor` 不区分「进程加载的版本」与「磁盘上的版本」**：文件更新后进程未重载时，它显示旧版本却不报警。现在两个版本都打印，不一致直接提示「改了代码没重启，ESM 已缓存」。
4. **README 的 License 节丢失**：某次 read→write 把文件末尾截掉，正文里只剩 TOC 的链接。已从 git 历史恢复（`## 📄License 与致谢` + 3 条致谢）。
5. **README 有 4 个坏链**：`#它做到了什么` / `#设计依据` / `#已知限制…` / `#license-与致谢` —— 标题带括号后缀，TOC 却用短锚点。已简化标题（说明挪到正文首行），现 25 标题 / 23 TOC 链接 / **0 坏链**。
6. **README 残留「145 个测试」**：已改 201。

### Changed

- 源副本 `package.json` 版本对齐到发布副本（此前源是 0.13.0、发布是 0.13.1，`doctor` 会显示错版本）。
- 6 个历史测试（v073/v081/v081b/v083/v084/v084b）同步到源副本：此前源只有 155 项测试、发布副本 201 项，照 README 在源目录验证会对不上。现在**两处都是 201**。
- `DELIVERY.md` 新增「两份目录的真实差异」表（角色/代码 SHA/测试数/docs/state），并写明「改代码改源副本、发布前复制到发布副本、不要整目录覆盖」。

### Tested

- 源副本：`node --test test/*.test.mjs` → **201 / pass 201 / fail 0 / todo 0**
- 发布副本：**201 / pass 201 / fail 0 / todo 0**
- `node bin/doctor.mjs` → 退出码 0；版本一致性检测生效（当前提示进程 0.13.0 vs 磁盘 0.13.2）
- TOC 锚点校验脚本：25 headings / 23 links / **broken=0**
- 过期数字扫描（145/83/105/63 个测试、probeChars(64)）：**全部 clean**
## [0.13.1] — 2026-12-13

### Changed（docs-only，不改运行时代码）

按交付模板补齐八项里的第 ⑦、⑧ 两项：

- **⑦ 图标排版**：README 每个一级标题配 emoji（**紧贴标题文字、不留空格** —— 这样 GitHub 生成锚点时会去掉 emoji，TOC 链接不会坏，满足模板「不得有坏链」的硬性要求）；表格列头与关键行配 📏 / 🔍 / ⚖️ / 🩺 / 🔒。
- **⑧ 截图**：新增 `docs/screenshots/console.svg`（5,652 B）。**这是脱敏示意图，不是真实截图** —— 真实界面含用户名（邮箱）、本机路径（`C:\Users\...`）、其他项目名与窗口标题，按模板的隐私要求（不得含用户名 / 本机路径 / 窗口标题 / 他人隐私 / 未公开数据）未上传。已做 6 项隐私扫描，全部 0 命中。
- **新增结构节**（按标准 README 模板）：`🎯一句话`、`⏱️30 秒看懂`（Mermaid 流程图 + 三个数字）、`🏁它做到了什么`（✅ 已达成 / ⚠️ 部分达成 / ❌ 未做，三档都给证据）、`📐设计依据`（每条判断 → 引用 → 落地）。
- **新增 `ABOUT.md`**：小红书风格（标题带数字、前 3 行说完、每段 ≤3 行），含「为什么会有这个」「我怎么做的（可溯源）」「和别人的差别」「现在到哪一步了」「下一步」。
- 「成本与边界」改名「已知限制（做不到的 / 做不好的，每条给原因）」。
- 修 README 的一处自我矛盾：原「第三次」（分片依赖，标 todo 未修）与「第四次」（同一问题，已修）说的是同一件事 → 合并为三次判据纠错 + 新增真正的第四次「我们从没测过强制中文的代价」。

### Tested

- 未改运行时代码：`node --test test/*.test.mjs` → **201 / pass 201 / fail 0 / todo 0**（与 v0.13.0 一致）。
- README 现 697 行；TOC 锚点全部随标题同步（emoji 不参与锚点，链接不会坏）。
## [0.13.0] — 2026-12-13

### 补齐 M1 的最后一个洞：cooldown 路径也截断

v0.12.0 只处理了 gave-up。cooldown（冷却期）是直通路径 —— 没有 buffered、也不做判定，
所以冷却期内被判英文的思考仍会原样落盘。现在冷却期也跑一次 `probe()`（只用来决定要不要截断，
不丢弃、不重采样），判成英文就记 `truncated`（`stage:"cooldown"`）。

### D4 从「完全不可见」变成「可度量」

`probe()` 判出中文就放行，此后的 reasoning 块不再被检查 ——「首段中文、第二段英文」会静默漏放。
真正拦它要扣留到流结束（拿延迟换覆盖）。本版先加旁路监视 `watchLateBlocks`（默认开）：
仍然原样透传、不加延迟，但会把后续每个 reasoning 块在块尾判一次，判成英文就记 `late-latin`
（带块长度与 `whyCode`）。**漏了多少从此可度量，再决定值不值得为此付延迟。**

### 三重逃生开关

插件一旦加载失败，面板与斜杠命令会一起失效。现在有三个互不依赖的关闭方式：
① `enabled:false` 配置 ② 环境变量 `DSH_ZH_THINKING_OFF=1` ③ 文件哨兵 `<stateDir>/off`。
`apply` 事件里会记 `cfg.offReason`（env / file / config），排查时不用猜。

### 真 A/B：按调用序号交替 probeChars

生态里 0 家做过真 A/B。本版加最小可用版本：`abProbeChars: [192, 256]`（默认 null = 关），
按调用序号奇偶分流，事件带 `arm` 与 `armProbeChars`，统计按 arm 分组比 retry 率。
**为什么只能 A/B 它**：`cjkRatio` 在 v0.11.0 已退役；`truncateDropped` 会让用户看到的内容在
两次调用间抖动，不能在生产里交替；`probeChars` 只影响「判定前攒多少字符」，差异小、可回滚。

### Tested

- `node --test test/*.test.mjs` → **150 / pass 150 / fail 0 / todo 0**
  （新增 `v0130.test.mjs` 5 条：late-latin 三态 + 冷却期截断两态；`v0130b.test.mjs` 5 条：
  arm 交替 / 零侵入 / 三重开关三态）。

### Known issues

- **D3（请求链不重跑）本版未做**：它要求「让 step 失败、交给宿主 `dsh-llm-retry` 原地重跑」。
  该机制在 `app.asar` 里，本机没有现成解包，**没有一手证据就不改这条架构路径** ——
  赌错的代价是整条调用链失败。前置条件：解包宿主源码，确认 `dsh-llm-retry` 的挂载点与重试条件。
  当前 retry 率已从 0.31%（v0.10.0）降到 0/19（v0.11.0），重跑发生得极少，优先级可降。
- **A/B 只能按调用序号分流**：`llm/stream` 拿不到稳定的 sessionId，所以同一会话内会交替；
  比较时需接受这个噪声（这也是比真正随机分流差一档的地方，如实记下）。
- `truncateDropped` 仍默认关；GUI 渲染未真机验证。

## [0.12.0] — 2026-12-13

### 落盘截断（M1）：判死的英文思考不再作为下一轮范例回灌

**问题**（COMPARE.md §1.4 D1）：DSH 会把历史 reasoning 原样发回模型。`gave-up` / `cooldown`
两条路径把被判英文的思考原样交给下游 ⇒ 它进了会话历史 ⇒ **下一轮模型读到「英文思考是被接受的范例」**。
13.9 天实测累计 **2,139,123 字符**（占全部被判英文的 44.4%）—— 插件在给自己造反例。

**修法**：新增 `truncateDropped`（默认 `false`）。开启后，gave-up 路径把 reasoning-delta 全部丢弃、
把 reasoning 块尾的正文换成 `[已省略 N 字符英文思考]`；正文块 / 工具块 / usage / finish 一个字节不动。

**实现上踩了一个坑，值得记**：第一版只处理 `probe()` 返回的 buffered —— 但 `probe()` 判出 latin 就
提前 return，**此时流里还有一半没消费**（`block-end` 还没到），随后普通 `drain(iter)` 把剩下的
reasoning-delta 原样吐了出去（实测 `outChunks=1` 但下游仍收到 8 个 delta）。所以截断必须做进 drain：
新增 `drainTruncating()`，reasoning-delta 一律不吐、block-end 改写正文。

**事件**：新增 `kind:"truncated"`，带 `truncated`（这次落盘确实被截断）、`bufferedRewritten`
（buffered 里改写的 block-end 数，判死时通常是 0）、`discarded`（丢弃字符数）。

### Tested

- `node --test test/*.test.mjs` → **145 / pass 145 / fail 0 / todo 0**
  （新增 `test/v0120.test.mjs` 6 条：delta 不落盘、块尾换摘要、其他块不动、truncated 事件、
  默认 false 行为不变、中文不受影响）。

### Known issues

- **`truncateDropped` 默认关闭**：这是行为变更（会改变会话历史里能看到的内容），
  需要真机验证「摘要块在 GUI 里渲染正常」之后再考虑默认开。
- **`cooldown` 路径未覆盖**：冷却期是直通路径（没有 buffered），要截断得另写一段；
  当前只处理 gave-up。冷却期内被判英文的内容仍会原样落盘。
- 真机未验证：需重启宿主后打开开关，确认 GUI 不炸、且下一轮请求里读不到那段英文。

## [0.11.0] — 2026-12-13

### 判据换轨：head 只看「有没有中文」，分片依赖消失

三个根因（全部来自 A-382 的实测：同一段真实思考按 7 字符切片判中文、按 11 字符切片判英文）：

**① `cjkRatio` 在 head 阶段退役。** `cjkRatio = han/cleanLength` 随文本增长**非单调** ——
同一段文本在 168 字符处占比达标、到 175 字符处跌破 0.25，判据就在 cjk 与 pending 之间闪烁；
而 `probe()` 采取「首次非 pending 即定论」，于是**取样点由 chunk 粒度决定**。
现在 `han >= minHan` 直接判 `cjk`（汉字只增，条件单调），「几个汉字 + 大段英文」的套话掩护
交给块尾 `fullStats`（行占比 + 句段判据，han<100 时启用）。

**② 零汉字分支加最小证据量 `MIN_HEAD_EVIDENCE = 48`。**
原来只要「当下没有汉字 + 英文特征够了」就判死，于是「路径被 `stripNoise` 剥掉、汉字还没进来」
的空窗期会被当成英文（真实样本 T10S205：step=1 判 latin、step=7 判 cjk，whyCode=head-zero-han）。
48 是扫出来的唯一同时满足「真实块六种分片全 cjk」与「六条短英文全 latin」的值
（`work/tmp/min-scan.mjs` 扫 0/32/48/56/64/72/80/96 八档）。

**③ 零汉字分支加中文标点条件 `cjkPunct === 0`。**
单靠最小证据量区分不了两类文本 —— 短英文句的干净长度（63~74）与空窗期长度重叠。
但中文标点（`（1855B）。`）**不依赖汉字出现的位置**：有中文标点就说明这段是中文文本，
没有才可能是真英文。

### 实测

| 指标 | v0.10.0 | v0.11.0 |
|---|---|---|
| 747 块真实语料误杀 | 3 条 / **0.40%** / 丢弃 2,498 字符 | **1 条 / 0.13% / 丢弃 262 字符**（−89.5%） |
| 真英文召回 | 6 短句 + 1256 字符长段全拦 | 不变，仍全拦 |
| 真实块分片一致性（T4S9 / T9S189 / T10S205 × 7 种分片） | 不一致（`7=>cjk` vs `11=>latin`） | **全部 cjk** |

### Tested

- `node --test test/*.test.mjs` → **139 / pass 139 / fail 0 / todo 0**
  （v0.10.0 的两条 `todo` 已转成硬断言：它们现在真的通过，而不是被标记盖住）。
- 新增 `test/v0110.test.mjs` 6 条：head 单调性（含逐字符增长不回落）、中文标点证据、
  最小证据量、`explain` 与 `classify` 不分叉。

### Known issues

- **残余 1 条误杀**（T6S6，han=49）：英文段够长时仍会被句段判据判死。再压需要按行/按句滚动判定，
  成本高于收益，暂留。
- **真机未验证**：`lib/judge.js` 改动需重启宿主（ESM 已缓存）。重启后应先跑
  `node bin/doctor.mjs` 确认段仍在请求里，再看 `events.jsonl` 的 retry 率是否下降。

## [0.10.0] — 2026-12-12

### 观察模式：把「改判据只能真丢」变成「先看一周真实流量再决定」

生态里 16/80 家有 dryRun（`work/dsh-plugin-survey/COMPARE.md` 附录 I5 #2），我们 0 家 ——
所以 v0.9.0 的判据修正只能靠离线回放验证，而回放只用了单一会话的历史语料，替代不了真实流量。

- **`dryRun` 配置（默认 false）**：判定照跑（同样的 compute、同样的字段），但**不丢弃、
  不重采样、不计熔断**，只写一条 `kind:"dry-run"` 事件，带 `wouldDiscard`（本该丢弃的字符数）
  与 `whyCode`；放行路径与无插件时逐 chunk 相同。
- `lib/stats.js` 新增 `dryRuns` / `wouldDiscardChars` / `dryRunRate` / `byWhyCode`。
  `dry-run` 的 `wouldDiscard` **不并入** `discardedChars`，`retries` / `gaveUp` 也不受影响
  —— `test/v0100.test.mjs` 有交叉断言守着这条边界。

### 提示词改成「可判定首句 + 正向示范」

原来只有黑名单（Let me / I need / …）。dsh-zh-yayan 的实测指出黑名单是辅助，给 2 个中文首句
范本才把触发率从 39.7% 压到 13.4%。本版在 `PROMPT_SECTION` 里加了两句正向示范，
段首仍是「【思考语言】」—— 注入的这段本身不许用英文开头。

### 原因码：head 与 full 两阶段都有机器可读诊断

- `lib/judge.js` 新增 `whyCode(fullStats)` 与 `headCode(text, opts)`：
  `han-guard / zero-han / english-lines / english-run / cjk-body / short` 与
  `head-hangul / head-kana / head-zero-han / head-window-spent / head-latin`。
  两者与 `fullStats()` / `classify()` 的分支一一对应，测试有交叉断言防漂移。
- **修 D2（`gave-up` 分支漏记诊断）**：v0.8.1 起 `retry` 分支记 `fullWhy`，`gave-up`
  分支一直没记 —— 0.8.0~0.8.3 期 261 次全文判定 0 条诊断，12-03 的 94 次误杀因此只能事后读码还原。
  本版两条分支都带 `fullWhy` + `whyCode`。
- 顺带发现一个比 D2 更大的洞：v0.8.4 之后**几乎所有 retry 都来自 head 阶段**，而 head 阶段此前
  一个诊断字段都没有。`headCode` 就是补这个洞。

### Changed：修法 E 加汉字数守卫（防误杀面扩大）

v0.9.0 的句段判据（连续英文句子段 ≥150 字符 且 ≥40%）在「中文主体 + 一行英文引用」的形态上会误杀：
`test/v083.test.mjs:53` 的样本是 4 行中文思考 + 1 行英文引用、汉字约 120 个，整段被判死。
本版给句段判据加前置条件 `info.han < 100`：

- `han ≥ 200` → `FULL_HAN_GUARD` 直接放行（v0.8.2 起）；
- `100 ≤ han < 200` → 「中文主体但被英文引用拉低占比」的灰区，交回原双判据（字符占比 + 行占比）；
- `han < 100` → 才交给句段判据，它本来就是为「中文套话 + 纯英文正文」设计的。

同时更新两条 v0.8.x 时代的旧期望（`v083.test.mjs` 的「≤3 行中英夹花」、`v084.test.mjs` 的
「/judge 终审放行」）：它们的样本形态（15 汉字 / 8 汉字 + 150~200 字符英文）正是句段判据的目标，
判 `latin` 是判据换轨的正当结果，不是放宽门槛 —— 两条测试都写明了理由与守卫条件。

回放验证：747 块真实中文语料 step=1 仍是 **误杀 3 条 / 0.40% / 丢弃 2,498 字符**，与收紧前逐位相同；
真英文 6 短句 + 1256 字符长段仍全拦。

### Added：分片不变性测试（把已知缺陷钉成 todo，而不是假绿）

判据本该是「这段文本的函数」，实测却也是「chunk 切法的函数」。新增 `test/v0100-fragment.test.mjs`：

- 对同一段文本按 **7 / 11 / 64 / 256 / 1024** 五种分片各跑一遍真实 `probe()`（经 `apply()` 挂的真 listener + `dryRun` 读事件反推 verdict），断言 verdict 与 stage 一致。
- 4 个**自造**样本（纯中文技术思考 / 中文开头英文正文 / 纯英文 / 极短中文）在 5 种分片下全部一致 —— 这恰好说明**自造样本测不出这个问题**。
- 2 个**真实敏感块**（来自 `sess-4d52.jsonl`，han=46 与 han=26，cjkRatio 落在边缘）标 `todo` 并打印实测差异：
  - `realT9S189`：`7=>cjk` vs `11/64/256/1024=>latin/head`
  - `realT10S205`：`7=>inconclusive` vs `11=>latin/head` vs `64+=>inconclusive`
- 全量：**128 tests / 126 pass / 0 fail / 2 todo**，exit=0。todo 会在报告里显式出现，不被 `assert.ok(true)` 盖成假绿。

**根因（已落盘 A-382）**：①`cjkRatio`（han/cleanLength）随文本增长**非单调** —— 同一文本 168 字符处占比达标、175 字符处跌破 0.25，判据在 cjk 与 pending 之间闪烁；②`probe()` 采取「首次非 pending 即定论」，取样点由 delta 粒度决定，`frag-diag.mjs` 实测 T4S9 在 step=1 时 169 字符判 cjk、step=7 时 406 字符判 latin。

### Fixed：用户取消不再被算成「模型顽固」

`gave-up` 分支从 v0.1.0 起就没有检查 `options.signal.aborted`（`retry` 分支一直有）。
后果：用户点取消时仍记一次 `gave-up` 并推进 `state.streak`，把「用户放弃」算成「模型顽固」——
熔断冷却可能被一串与模型无关的取消提前触发。

- 现在取消时记 `kind:"aborted"`，不累加 streak、不改 cooldown；`discarded` 仍按实际丢弃量记。
- `stats.js` 的「最近事件」把 `aborted` 纳入，面板里取消与顽固分得开。
- 来源：二轮精读（`work/dsh-plugin-survey/round2/sweep-a.md`）读 Stars-ETO / zjl1989 / yuna78 时回看自家代码发现，非推测。

### order 从硬编码改成运行时探测

原来 `order: 10250` 硬编码，只比宿主上界 10200 高 50。宿主上调上界后我们的规则会静默排到
persona 后缀前面，recency 打折且没有任何报错。

- 新增 `probeHostOrder()`（照 `dsh-zh-yayan/index.js:406-414`）：
  `getSectionOrder("DEPLOYMENT_PERSONA_SUFFIX")` → `max(11200, 宿主上界 + 1000)`；
  方法缺失 / 抛错 / 非有限值一律回退 11200，绝不把异常抛给插件加载。
- `test/gate.test.mjs` 的旧断言钉死了 `10250`，本版把断言改成「排在宿主全部 section 之后」
  这一性质，并新增 3 条探测用例（跟随 / 抛错 / 方法缺失）。

### Tested

- `npm run check` → 6 个文件 `node --check` 全通过。
- `node --test test/*.test.mjs` → **119 / pass 119 / fail 0**（v0.9.0 是 99；新增
  `test/v0100.test.mjs` 17 条 + `gate.test.mjs` 的 order 断言改写）。
- 失败归因（同 v0.9.0 纪律）：v0.9.0 基线里 `test/gate.test.mjs:298` 断言 `order === 10250`，
  本版改 order 后它必然红 —— 那是**断言钉住了旧硬编码值**，不是功能回归。

### Known issues

- **`dryRun` 未真机验证**：需重启宿主后打开开关，比对 `dry-run` / `wouldDiscard` 与离线回放
  的命中率是否同量级。这是唯一能证明观察模式可用的验收。
- **few-shot 的提示词效果未实测**：只有 yayan 的外部数据（39.7%→13.4%），本机无对标。
- **M1 落盘截断本版未做**：gave-up 的英文思考原样落盘回灌，13.9 天累计 2,139,123 字符
  （占全部被判英文的 44.4%）。要改 `block-end` 的 chunk 结构并真机验证渲染不坏，
  等 dryRun 跑一周后再动。

## [0.9.0] — 2026-12-12

### 判据标定：真实语料回放把误杀压到 0.40%

v0.8.x 的闸门策略（拦流 + 整段丢弃 + 重采样）是正确的方向，但判据**从未在真实语料上校准过**。用本机一个真实会话（10 turn / 865 step / 747 个含 reasoning 的 assistant 消息）回放 `lib/judge.js` 得到两个数：

- 747 块里 **34 块（4.55%）正常中文技术思考被判英文并丢弃**，逐条人工核对无一条真英文（全是含路径、配置项、代码标识符的中文思考）。
- `events.jsonl` 里 2,696 条真实 retry 中 **84.6% 是"有 ≥3 汉字却判 latin"**，它们合计丢弃 4,765,656 字符 = 全部丢弃量的 **98.5%**。

根因不是判据"不够硬"，是三处结构性缺陷叠加。本版逐条修掉：

### Fixed

- **`probeChars` 64 → 256**。规则⑤（窗口用尽仍无汉字 → 判英文）是误杀的主要出口，而**真英文全部在 29–35 字符就被规则④（无汉字 + 英文词≥6 + 字母≥24）拦下**，与窗口大小无关 —— 加大窗口只是少冤枉中文长块，不增加英文检出延迟。实测误杀 34 → 5（单看这一条），多扣上限 192 字符。
- **`classify()` 补汉字绝对量护栏**（修法 B）。`fullStats()` 早就有 `FULL_HAN_GUARD=200`（汉字 ≥200 直接认中文），`classify()` 却没有 —— 同一份代码里两个阶段判据不一致，导致 han≥400 的中文长思考死在首判上、却在全文终审里 100% 会被放行。插在占比门槛之前，成本为零（真英文汉字恒 0）。
- **块尾判不出时交全文终审复核**（修法 D）。原来 `block-end` 分支是 `verdict === "latin" ? "latin" : "release"` —— 直接放行。窗口加大后，长度 < `probeChars` 的"中文开头 + 英文正文"块会永远 pending 而被放行，这是 v0.8.6 两条端到端测试长期红的直接死因。
- **`fullStats()` 新增句级英文段判据**（`englishRunScan`，修法 E）。行级判据（`englishLineScan`）只能回答"这一行/这一句是不是纯英文"，对"一句中文套话 + 后接一大段无中文标点的英文"完全不敏感（实测该形态 `scan.lines=1, englishLines=0, lineShare=0%`）—— 整段因为含几个汉字就被算成中文段。新判据抽取"连续英文句子段"并算它占正文的比例，阈值 `enChars≥150 && ratio≥0.4`。标定：747 块真实中文思考中 `enChars≥100 且 ratio≥0.1` 命中 **0 块**，而目标形态实测 ratio 是 81% / 91% —— 8 倍以上分离度。这是 v0.8.1 删掉的那条 JSDoc 兜底的正解替代：不靠"汉字数少"（会误杀中文），靠"英文构成连续句子段"这个形态。
- **`explain()` 文案不再给出假解释**。旧实现对 han=3 / minHan=3 / 占比 10% 的文本输出"汉字 3 < 3"，真正的未满足项是密度阈值 —— 用户照着调 minHan 却发现不生效。现在逐条对应 classify 里实际未满足的条件（汉字不足 / 占比不足 / 窗口未满），并把 `cjkRatio` 一起传入。

### Changed

- `classify` / `explain` / 面板滑块的 `probeChars` 默认值统一为 256（三处原本各自 `?? 64`，是漂移隐患）。
- `fullStats` 的 `why` 增加句级英文段的比例说明。

### Tested

- `node --test test/*.test.mjs` → **99/99 通过**。
- 需诚实说明：**v0.8.6 的测试基线本身就是 3 条挂**（`test/gate.test.mjs:201`、`test/v080.test.mjs:186`、`:226`），从 v0.8.1 之后 6 个版本无人复跑。三条的归因都不是功能回归：`:201` 的断言盯的是 v0.7.x 的静态常量 `RETRY_HINT`，而 v0.8.0 起指令已改由 `retryHint(sample, stage)` 动态生成（现在 `RETRY_HINT` 是残留死导出）；`v080.test.mjs:15` 的 `classify(t)` 不带 opts 而隐式依赖 DEFAULTS（已显式钉 `{probeChars: 64}` 并注明"本测试意图是密度防线，与窗口大小无关"）；`:186/:226` 由修法 D + E 解决。
- 回放标定脚本随仓库外附：多帧 zstd 会话解码 + 判据回放 + 参数扫描，**从插件 DEFAULTS 实读参数**（避免"标定脚本与真跑不同参"）。

### Known issues

- 判定仍依赖 chunk 切片方式（同一会话 step=1 → 3 条误杀 / step=8 → 5 条 / step=16 → 6 条），`test/` 里仍无 chunk 边界不变性测试。
- 残余 3 条误杀（0.40%）都是"前 256 字符里汉字确实太少"的前缀证据不足，要再压必须改判定形态（按行/按句滚动判定而非纯前缀）。
- 标定语料来自**单一中文技术会话**；首 token 延迟影响与真跑后的 retry 率改善（预期 6.39% → 1% 量级）都还需要装机实测。
- `RETRY_HINT` 已成残留死导出（生产路径不再使用，仅测试引用），下一版删除。
- v0.8.1–v0.8.6 未留下 CHANGELOG 条目（历史缺口，不补造）。

## [0.8.0] — 2026-12-03

### 全文终审：拦下"中文开头、正文英文"的真实漏网

真实使用中最高频的漏网形态是**开头摆几个中文字、正文全程英文**——v0.7.x 只看开头，这类思考直接放行。v0.8.0 用三道防线闭环：

- **全文终审 `fullScan`（默认开）**：判成中文后不立即放行，继续扣住 chunk 直到整个 reasoning 块结束——此刻全文都在缓冲区里、正文一字未流出——对全文做语言占比终审，英文主导就整段丢弃重采样。事件记 `stage: "full"` 区分开头判死（`head`）与终审判死（`full`）。
- **中文密度阈值 `cjkRatio`（默认 0.25）**：窗口内汉字占比低于阈值不认中文，防"套话掩护"；0 = 关闭恢复旧行为。中文夹英文术语不受影响。
- **重采样指令分级 `retryHint(sample, stage)`**：终审判死时明确点名"中途大段转成了英文，不允许只开头摆几个中文字"，比泛泛禁令更针对。

### 不降智、不失真的保证

- 全文终审**只在 reasoning 块内多扣**，正文 / 工具调用 / usage / finish 的下发时序与内容零改动；判为中文后整块一次性放行，无半截思考。
- 判定是纯本地字符统计（不调模型、不看内容语义），阈值保守 + fail-open：判不出一律放行。
- 会话历史记录的是重采样后的完整流，多轮上下文没有"被截断的思考"残留。
- 预算敏感场景 `fullScan: false` 一键退回 v0.7.x 行为（多扣上限 `scanKeep` 默认 16K 可调）。

### 其他

- 统计新增 `fullRetries`（终审拦截次数），面板概览与"按模型"可区分两种拦截来源。
- 面板"判定参数"分组新增全文终审开关、密度阈值、终审上限三个控件。
- 测试 92 → 105（新增 v080.test.mjs 13 条：终审集成、密度防线、指令分级、配置归一）。
- 文献背书：**此处原写「跨语言思维链研究（arXiv 2508.14828，Target-CoT vs En-CoT）支持『目标语言推理不劣于英语推理』」—— 这是误引，2026-12-13 核对原文后更正**。该文实际结论相反：`scaling reasoning model size improves multilingual task performance in En-CoT, but **Target-CoT performance lags behind**. This gap widens for tasks requiring long, multi-step CoTs such as mathematical reasoning.`（英文推理更强，用目标语言推理落后，数学类长链任务差距更大）。它支持的是「多语言预训练能同时改善两种模式」，不是「目标语言不劣」。真实取舍见 README「代价」节。

## [0.7.4] — 2026-12-01

### Added
- **韩语谚文判定**：谚文主导的思考（谚文 ≥ `minHan` 且 > 汉字）按非中文处理，与英文/日文同路丢弃重采样；韩文汉字词混排（谚文 > 汉字）不误判，中文引用少量谚文（谚文 ≤ 汉字）不误伤。`analyze()` 返回 `hangul` 计数，`explain()` 给出"谚文 N 个 > 汉字 M 个，判为韩文思考"理由。
- **`keepDroppedSample` 隐私开关**（默认关）：开启后 retry/熔断（gave-up）事件额外存被丢弃思考的全文（≤4096 字符），面板"事件"标签出现"被丢弃思考全文（N 字）"可展开块；关闭时只存 160 字符摘要，与历史行为一致。

### Changed
- Roadmap 清空：全部条目已实现（样本原文查看 → v0.7.4，多语言判定 → v0.7.3/0.7.4）。

### Tests
- 83 → 92：新增韩文判定 5 条（主导判定/不误伤/计数/explain 理由/汉字词混排）+ `recent` 全文透传 + 闸门集成 3 条（默认关不存全文/开启存全文且 4096 截断/熔断事件同样携带）。

### 实测（真机，2026-12-01）
- v0.7.3 重采样点名反馈上线后新窗口：retry 3 次全部重采样成功（历史成功率 43.2% → 新窗口 100%，样本量小仅供参考）；empty-reasoning 占比 31% → 13%。

## [0.7.3] — 2026-12-01

- 日文假名判定：假名主导的思考按非中文处理，走丢弃重采样同路；重采样指令点名被丢弃思考的英文开头样本，针对性反馈提高重采样成功率；按模型统计新增空思考率与重采样成功率两列

## [0.7.2] — 2026-12-01

### Changed（按用户反馈）
- **自动展开默认关闭**：`autoExpand` 默认值 `true` → `false`（`DEFAULTS` 与 `cordis.patch.yml` 同步），避免与另一个自研 DSH 插件冲突；需要时在管理面板打开。
- **修复"自动展开"开关失效**：v0.6.0 增量引擎只读 `expandMode`，从未读取 `autoExpand`——面板上的总开关是摆设。现在 `getMode()` 三重门：`/config` 未返回前不动（窗口期不展开）→ `autoExpand === false` 一票否决 → `expandMode` 显式值优先。

### Tests
- 70 → 72：新增 `autoExpand=false 一票否决` 与 `/config 未返回前引擎不动（窗口期门）` 两条回归。

## [0.7.1] — 2026-12-01

### UI（按用户反馈）
- **开关控件对齐原生**：设置面板里的 Toggle 从复选框（checkbox）改为与 DSH 原生设置一致的开关按钮——无描边胶囊 44×24、纯白 knob 20、关闭态轨道 `#d9d9d9`、开启态轨道用 `--dsw-alias-brand-primary`（浅色主题实测即原生黑 `#0f1115`），0.18s 过渡，`role="switch"` + `aria-checked` 可访问性。
- **移除通用设置里的"中文思考闸门"快捷开关**：它与管理面板"强制闸门"开关完全同一功能（都读写 `config.gate`），按用户指令去重，只保留面板内入口。

### Fixed
- 清理 link 副本包根的游离测试文件副本（历史同步事故残留），避免 `node --test` 全量运行时按错误相对路径加载导致 6 个文件级失败。

## [0.7.0] — 2026-12-01

### Added
- **判定即停**：probe 只累积前 ~2K 字符（`SAMPLE_KEEP`），判出结果立刻放行/丢弃——开头是长代码块、shell 粘贴的思考流不再无限累积导致卡顿，也不会被误杀（`stripNoise` 先剥噪声再判，测试固化"长代码开头 fail-open 放行"）。
- **`dropped` 精确计量**：每次被丢弃的 reasoning 按实际收到的 delta 长度累计（此前用文本缓冲长度近似）。
- **重采样成功率**：`stats.retrySuccessRate = okAfterRetry / retries`（无 retry 时为 `null`，面板显示 —）；总览新增"重采样成功 X/Y（成功率 Z%）"。
- **token 开销估算**：`discardedTokensEst = discardedChars × 0.75`（中文 1 字/token、英文 4 字符/token 混合口径），面板注明估算；成本章节新增 token 开销账。
- **RETRY_HINT 重写**：从纯禁令改为"正面示范 + 点名语言"，实测更有效且更短（few-shot 原则）。
- **展开/收起上报**：自动展开引擎的每次 `auto-open` / `auto-close` 都会记入 `probe.jsonl`（v0.6.0 重构时上报缺失，可观测性缺口）。

### Changed
- **事件 `discarded` 语义统一为本次增量**（旧版是累计快照，同一调用的丢弃量会被统计 2~3 遍）；`ok` / `ok-after-retry` 显式记 0。
- 测试 63 → 68。

### Fixed
- `gave-up` 分支丢弃量漏计（丢弃统计里熔断场景完全缺失）。
- `stats.js` 中 `retry` 事件的 `discarded` 从未计入 `discardedChars`（retry 不在 `CALL_KINDS`，被提前过滤）。

## [0.6.0] — 2026-12-01

### Added
- **自动展开增量状态机（v0.6.0）**：借鉴 Cursor `ReasoningRow` / nexus-ui `Reasoning` / opencode `auto` 模式，把"每 120ms 全页扫描"换成 `MutationObserver` 入队 + `requestAnimationFrame` 合帧处理（约 16ms 级），打开对话思考一出现就展开，不再等几秒~十几秒。
- **流式展开 + 完成自动收起**：用折叠头文本是否变化推断流式状态（`ACTIVE_WINDOW_MS=1800`），思考中展开、稳定后延迟 `SETTLE_GRACE_MS=320` 收起成一行；`auto` 模式下已完成的历史轮次不再强行展开，回看不被打扰。
- **图标不跳**：同节点 click 有 `CLICK_COOLDOWN_MS=260` 冷却 + 最多 `MAX_RETRY_CLICK=4` 次补点；自己发起的 click 记入 programmatic 集合与用户点击区分，避免 React 回退导致的 toggle 抖动。
- **用户覆盖优先**：用户手动收起过的块记 `userClosed`，之后不再自动展开；`userClickAt` 400ms 内自动展开让路。
- **`expandMode` 四模式**：默认由 `all` 改为 `auto`；新增 `off`（完全不自动展开）。`test/autexpand-v060.test.mjs` 8 项覆盖增量展开/冷却/用户收起/完成收起/前缀判定。

### Changed
- `DEFAULTS.expandMode` 与 `cordis.patch.yml` 默认值 `all`→`auto`；控制台设置项增加 `auto` / `off` 两档。
- 全量测试 55→63 个，全绿。

## [0.5.1] — 2026-11-29

### Fixed
- **修复客户端无法激活**：v0.5.0 的 `lib/client.js` 把 `styles` 写进了 `inject` 数组，但 `styles` 是宿主 Builtin（用 `require("styles")` 取），不是可注入 Service，导致 Cordis 一直等待这个不存在的依赖，界面永不激活并提示 `waiting for activation`。已将注入清单改回 `["slots"]`。

### Changed
- 配套测试 `test/client.test.mjs` 的 `inject` 断言同步改回 `["slots"]`；55 个测试全绿。

## [0.5.0] — 2026-11-29

### Added
- **界面重设计**：设置页面板改为四标签（总览 / 设置 / 事件 / 工具）控制台，全部采用宿主 `--dsw-alias-*` 主题 token，亮暗自适应；新增 `settings.general.item` 常规设置快捷开关（`/zh-thinking` 闸门一键切）。
- **7 日趋势与按模型统计**：`stats.js` 新增 `daily[7]`、`byModel`（按 provider/model 分组的中文率与丢弃字符）；概览页 24 小时分布与 7 日趋势并排展示。
- **判定解释 `judge.explain()` + `POST /judge`**：对任意文本给出 verdict、中文理由、建议动作与四个计数，可在控制台"工具"标签现场测试阈值。
- **斜杠命令 `/zh-thinking`**：`status` / `on` / `off` 免开界面查看闸门状态与实时冷却、切换闸门；由 `command` 配置键控制（默认 true）。
- **数据工具 API**：`GET /export`（导出全部事件 JSON）、`POST /clear`（需 `confirm:true`，归档后清空）、`GET /health`（版本 / 状态目录 / 实时熔断状态）。

### Changed
- **空思考块单列**：模型返回 reasoning 起始块但无任何 delta 时，事件记为 `empty-reasoning`（旧日志里的 `inconclusive` + 空样本兼容归入），不再混入 `inconclusive`。
- **熔断状态外置**：连续的判死次数与冷却截止时间从闭包移入 runtime，`/stats`、`/health` 与控制台实时可读。
- 事件日志因模型/路由原因出现大量空思考块时，统计口径不再被 `inconclusive` 污染。
- 测试从 39 增至 55（新增 explain、stats 新字段、4 条新 API、斜杠命令共 16 项）。

## [0.4.1] — 2026-11-27

- 仓库迁到 @xiaobu573040026（原名 sgy666），LICENSE / README / package.json / docs 里的链接与 clone 地址全部更新；本版不改运行时代码

## [0.4.0] — 2026-11-28

### Added
- **适配范围（README 新增章节）**：写明这是 **DeepSeekRuntime（DSH）** 的宿主层插件，实测 `0.2.2-rc.5`，声明 `engines.dsh: >=0.2.2-rc.1 <0.3.0-0`，并列出所依赖的宿主 API（`llm/stream` waterfall、`systemPrompt`、`webServer.register`、client slots）。
- **`docs/RELEASE.md`**：版本号规则（SemVer）、发布前检查清单、一键发布命令、手动兜底步骤、已知故障处置表。
- **`scripts/release.mjs`**：一键发布 —— 校验 → bump → 写 CHANGELOG → 打包 zip → commit → tag → push（HTTP/1.1 + 5 次重试）→ GitHub Release + 上传 `dsh-zh-thinking-v<ver>.zip` → 快照分支 `release/<ver>`。
- 仓库 About 改为**中文**，写明适配的应用与版本。

### Changed
- `.gitignore` 增加 `releases/`：压缩包只作为 Release 资产，不进仓库历史。

### Notes
- 本版没有改动运行时代码，行为与 0.3.0 完全一致；升级是为了让"版本 → 打包 → 发布"这条链路可复现。

## [0.3.0] — 2026-11-28

### Added
- **面板热生效**：监听器常驻，闸门由配置控制；每秒最多重读一次 `<stateDir>/config.json`，改 `gate` / 判据参数**下一次调用即生效**，不必重启宿主。
- **成本熔断**：`breaker`(默认 3) 次连续 `gave-up` 后进入 `cooldownMs`(默认 10 分钟) 冷却，冷却期内不再丢弃重采样；一次 `ok` 即清零。
- **24 小时分布图**：柱高=调用量，颜色=那一小时的最终中文率（绿 100% / 黄 ≥50% / 红更低）。
- `apply` 事件记录环境探测结果（`DSH_HOME` / `DSH_PROFILE` / `DSH_PROFILE_DIR` 是否存在）与 `pkgRoot`，便于诊断状态目录。
- `probe.jsonl` 2MB 自动轮转。
- 测试增至 39 个（新增熔断、配置优先级、客户端结构/判定回归）。

### Changed
- 配置优先级反转：`DEFAULTS < cordis.patch.yml < <stateDir>/config.json`，面板开关不再被 patch 默认值按回去。
- `stateDir` 默认固定为包目录 `.state`（`link:` 安装时即项目目录）；不再按 profile 环境变量猜目录 —— 宿主主进程实测不提供这些变量。
- `bin/report.mjs` 复用 `lib/stats.js`，支持 `--dir` / `--last N` / `--hours`。

### Fixed
- 自动展开误伤会话标题 / 分组标题：判定从"包含关键词"改为**前缀锚定**（`^(深度思考|思考过程|思考|思维|推理|thought|reasoning|thinking)`）。
- `stats.js` 中 `retry` / `gave-up` 不计入"英文开场 Top 榜"的问题（`CALL_KINDS` 过滤早于 opener 统计）。

## [0.2.0] — 2026-11-28

### Added
- **客户端半**（`lib/client.js`）：自动展开思考 + 设置页「中文思考」面板。
- **HTTP API**（`lib/api.js`）：`/zh-thinking/api/{stats,events,config,probe}`，带 `sameOrigin` 检查。
- **统计聚合**（`lib/stats.js`）：中文率、Top 开场词、小时分布。
- **命令行报告**（`bin/report.mjs`）。
- 首次在真实宿主上跑通：`apply` / `ok` / `retry` → `ok-after-retry`。

### Fixed
- `Panel` 不再使用 `React.useCallback`（宿主 client Builtin 只承诺 `createElement/useState/useEffect`）。

## [0.1.0] — 2026-11-28

### Added
- **`llm/stream` 闸门**：扣住 reasoning 开头、判语言、判英文则 `iter.return()` 丢弃整次 + 浅拷贝 options 重采样；`AsyncLocalStorage` + re-entry 标记双重防重入。
- **语言判定**（`lib/judge.js`）：剥代码块/路径/URL 后按汉字数与英文词数判定，`minHan` / `probeChars` 可调。
- **系统提示词小节**（order 10250）：便宜的第一道闸门。
- **事件日志**：`events.jsonl` + `makeSink`，失败静默不影响调用。
- 17 个测试。