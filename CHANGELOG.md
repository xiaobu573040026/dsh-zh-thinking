# Changelog

遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号用 [SemVer](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### Planned
- （Roadmap 已清空；下一阶段候选：判定阈值自适应、更多语言的字符集扩展按需添加）

## [0.8.6] — 2026-12-03

### 修复

- **介绍页的数字腐坏**。README 顶部两枚 badge 停在 `version-0.7.3` / `tests-83 passing`，`docs/DETAIL.md` 的命令示例停在"63 个测试"，`docs/xiaohongshu.md` 的自查清单停在"v0.8.4" —— 四处全部改成当前值。这类数字是人工发版最容易漏的地方，漏了等于介绍页在说谎。

### 新增

- `scripts/sync-docs.mjs`：把版本号与测试数同步到 `README.md`（两枚 badge）、`docs/DETAIL.md`（测试数量说明）、`docs/xiaohongshu.md`（自查清单）。幂等，找不到目标就跳过，不阻塞发布。
- `scripts/release.mjs` 在 bump 之后自动调用它，测试数从 `node --test` 的输出解析（`pass N`）——**以后发版不需要再记得改 badge**。
- `sync-docs` 内置断言：替换模板里若含未展开的 `$N` 直接抛错。v0.8.5 开发期真的发生过一次——`String.replace` 的回调返回值不会被展开，把 DETAIL 写成了 `npm test $1145$2（…）`。

### 说明

本版本**不改运行时代码**，功能与 v0.8.5 完全一致。

## [0.8.5] — 2026-12-03

### 新增

- `docs/EVIDENCE.md`：把"判据凭什么这么定"写成可复现文档。含证据分级（A 全量真机 / B 本地对照 / C 外部摘要级 / D 未获取）、19360 条真实思考全文的采样方法与三个工具链坑（多帧 zstd、ESM 路径、内存）、判据形制对比表、两个反例实验（去掉行占比门槛 / 短样本放宽）、定稿判据的四条顺序规则、**已知取舍**，以及"还没解决的"四条诚实清单。
- README 目录与对比表段落接入该文档，FAQ 前加"已知未解问题"指向。

### 说明

本版本**不改运行时代码**，只补交付文档：功能与 v0.8.4 完全一致。

## [0.8.4] — 2026-12-03

### 终审诊断闭环 + CLI 报告补全

v0.8.2 起 `index.js` 会在全文终审拦截的事件上写 `fullWhy`（汉字数/汉字占比/纯英文句字符占比/行占比/切句数），v0.8.3 又让 `/judge` 能自查判据 —— 但这两处诊断**都没走到用户实际看的地方**：

- `stats.recent` 没透传 `fullWhy`，面板「事件」标签只能显示"被判死"，显示不出"凭什么判死"；
- `bin/report.mjs` 还停在 v0.6 的口径，终端里看不到空思考块、终审拦截、重采样成功率、按模型分布、近 7 天趋势。

判据不能落到位就是没修好，所以本版把两处一起补：

- `lib/stats.js`：`recent` 条目新增 `fullWhy`（`verdict` / `han` / `hanRatio` / `englishShare` / `englishLineShare` / `englishLines` / `lines` / `latinLetters` / `cleanLength` / `why`≤300），数值字段一律规整（字符串数字转数字、`null`/`undefined` 归零），无诊断时为 `null` 而非空对象。
- `lib/client.js`：事件行在 kind 后加「终审」角标（`title` 说明"开头是中文、正文英文主导"）；新增 `.zt-why` 诊断行显示 `汉字 N（占比 X%）· 纯英文句字符 Y% · 行占比 Z%（a/b 行）· why`。新增 `.zt-stage` / `.zt-why` 两条 CSS（全用 `--dsw-alias-*` token 带 fallback）。
- `bin/report.mjs`：新增「空思考块 / 重采样成功率 / 终审拦截（full）/ 丢弃字符估算 token」四行，新增「按模型」（调用/中文/空思考/重采样/终审/重采样成功率/空思考率，7 列）与「近 7 天」两张表。
- 新增 `test/v084b.test.mjs` 4 条：`recent` 透传 `fullWhy`、无诊断为 `null`、数值规整与 `why` 截断、CLI 端到端输出（`execFileSync` 跑 `bin/report.mjs` 断言新行与按模型列）。测试 141 → 145。

## [0.8.3] — 2026-12-03

### 判定测试可自查终审结论

v0.8.2 把终审判据换成「汉字护栏 + 字符/行双占比」，但面板的判定测试只显示开头结论。用户遇到"中文思考被丢弃"时，无法分辨是密度防线拦的、终审拦的、还是模型真的写了英文 —— 判据不能自查就等于没修好。

- `POST /zh-thinking/api/judge` 响应新增 `final`（全文终审对象：`verdict` / `why` / `han` / `hanRatio` / `latinLetters` / `englishShare` / `englishLineShare` / `englishLines` / `lines` / `cleanLength`）。
- 面板「工具 → 判定测试」显示两段：**开头判定**（原 verdict + action + reasons）与**全文终审**（verdict + 汉字数与占比 + 纯英文句字符占比与行占比 + `why`），分隔线隔开。
- 新增 `test/v084.test.mjs` 5 条：`final` 字段齐全、开头判 latin 而终审放行（护栏生效）、全英文两判定一致、短文本终审放行、`minHan` 口径。测试 136 → 141。

## [0.8.2] — 2026-12-03

### 终审判据定稿：用真实思考全文校准，误杀归零

v0.8.1 的判据（纯英文长行字符占比 ≥50%）在本机真机上仍误杀了 114 条中文长思考。这次不再调阈值猜，而是把**本机全部真实 reasoning 全文**取出来做量化校准。

**数据来源与标注**（可复现）：从 DSH 自己的会话日志（`~/.dsh/sessions/<workspace>/<uuid>/session.v4.jsonl.zstd`，多帧 zstd 需按 magic 切帧解压）提取 **19360 条真实 reasoning 全文**，标注基准 = 汉字为 0 判「确定英文」（3444 条）、汉字 ≥400 判「确定中文」（3673 条）。

**判据形制对比**（真阳 = 拦住真英文比例 / 假阳 = 误杀真中文比例）：

| 判据 | 真阳 | 假阳 | 结论 |
| --- | --- | --- | --- |
| 全文汉字占比 <25%（v0.8.0） | 99.5% | 3.10% | 误杀 114 条，弃用 |
| 纯英文长行字符占比 ≥50%（v0.8.1） | 99.5% | 3.10% | 同上，行级切分救不了占比判据 |
| **字符占比 ≥50% 且 纯英文行占比 ≥70%** | **99.94%** | **0.00%** | 定稿主判据 |
| **+ 汉字 ≥200 一律放行** | **99.94%** | **0.00%** | 定稿护栏 |

被误杀的真中文长思考典型形态：`han=366 share=0.52`、`han=493/len=35926`、`han=730/len=72584` —— 全是中文思考里贴了大段代码、工具输出、英文引用，字符占比被拉低，但汉字绝对量明明很多。**汉字绝对量比字符占比稳得多**，所以护栏放在第一条，任何占比判据都不能翻盘。

### Changed

- **`FULL_HAN_GUARD = 200` 护栏**：汉字 ≥200 一律判中文思考放行（导出，便于文档与测试引用）。
- **双判据代替单占比**：`englishShare ≥ 0.5` **且** `englishLineShare ≥ 0.7` 才判英文主导 —— 少数超长英文行无法单靠字符占比翻盘。
- **删除 v0.8.1 的"汉字 <40 且占比 <8%"兜底**：被双判据完全覆盖，留着只是多一处可误杀的入口。
- `fullStats()` 诊断新增 `englishLineShare` / `lines` / `cleanLength`，`why` 里同时给出字符占比与行占比（`fullWhy` 随事件落盘，误杀可就地取证）。
- `cjkRatio` 只作用于开头密度防线，不再参与全文终审（`fullStats` 保留该参数仅为签名兼容）。

### 修复：按模型统计的 `fullRetries` 变成 NaN

用真实 `events.jsonl` 重放 v0.8.1 的 `/stats` 时发现 `byModel[].fullRetries` 是 `NaN`（部分模型是 `undefined`）。

根因：`stats.js` 里有**两处**建模型桶的字面量 —— retry 分支那处加了 `fullRetries: 0`，`CALL_KINDS` 分支那处没加。模型通常先走 `CALL_KINDS` 建桶，之后的 `fullRetries += 1` 就是 `undefined + 1 = NaN`。

修法：抽出唯一的 `emptyModelBucket(provider, model)` 作为桶构造点，两处都改用它；累加处先 `Number.isFinite` 校正再 `+= 1`（历史数据已写成 `NaN` 的也能恢复正确计数）；`byModel` 输出时非有限值归零，保证 JSON 里绝不出现 `null`。新增 5 条测试覆盖"两个建桶顺序 + 从未拦截 + head 与 gave-up 不计 + 真实日志形状"。

### 已知取舍

- **≤3 行的中英夹花样本放行**：行数太少时行占比噪声大（1 中 + 1 英 = 50%），强行拦下会误杀大量"一句中文 + 一段英文引用"。取舍原则：漏放只是保持旧行为（英文思考透传），误杀却是把整段中文思考扔掉重采样，直接触犯"不降智、不失真"硬约束 —— **宁漏勿杀**。真实长思考（≥4 行英文）覆盖率仍是 99.94%。
- 测试 122 → 136（新增 `v083.test.mjs` 10 条：护栏、护栏边界、零汉字、双判据两个方向、短样本取舍、诊断字段、过短正文；`v082.test.mjs` 5 条覆盖 `fullRetries` 分桶）。

## [0.8.1] — 2026-12-03

### 修复：v0.8.0 的两个真机缺陷（均由重启后回流验证发现）

- **终审误杀中文技术思考（严重）**：v0.8.0 的终审判据是"全文汉字占比 < `cjkRatio`(0.25) 且英文字母 ≥100"。技术性中文长思考里满屏标识符、路径、命令（`stats.fullRetries`、`fs.readFileSync`、`/zh-thinking/api/stats`、bash 片段……），这些字符全部计入 `cleanLength`，把汉字占比压到 0.25 以下 —— 真机上出现两段**一万多字符的纯中文思考被整段丢弃**（`discarded` 11835 / 10471）。v0.8.1 换成**句级英文占比**判据：跳过围栏代码块，按换行与中文句末标点（`。！？；`）切句，只有"正文过半字符落在零汉字、≥6 英文词的句子"上才判英文主导。中文思考夹标识符时每个句子都有大量汉字，不参与英文统计。
- **`/stats` 500（面板整块变瞎）**：`stats.js` 里终审计数写成了未声明的容器变量，只要日志里出现一条 `stage: "full"` 的 retry 事件，`GET /zh-thinking/api/stats` 就抛 `ReferenceError`。已改为本地计数并在返回值与 `byModel` 分桶里正确输出。105 条测试全绿却没抓到，原因是没有任何用例带 `stage: "full"` —— 已补 7 条覆盖该路径。

### Added

- **终审诊断 `fullWhy`**：终审判死时把依据（`why` / 汉字数与占比 / 行级英文占比 / 切句数）写进 retry 事件，误杀可就地取证，不必再靠猜。
- **`fullStats(text, opts)`** 导出：一次返回 verdict 与全部诊断字段，`fullVerdict()` 改为它的薄封装（行为等价）。
- 测试 105 → 122（`v081.test.mjs` 7 条聚合+HTTP 回归、`v081b.test.mjs` 10 条判定回归，含"中文技术思考不误杀""一句中文紧跟英文段不换行""中文句夹英文短语不误判"）。

### Changed

- 兜底判据从"汉字 <120 且占比 <25%"收紧为"汉字 <40 且占比 <8%"，只服务"整段英文几乎没有汉字"的极端形态。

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
- 文献背书：跨语言思维链研究（arXiv 2508.14828，Target-CoT vs En-CoT）支持"目标语言推理不劣于英语推理"的路线选择（摘要级证据）。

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
