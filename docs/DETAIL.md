# dsh-zh-thinking · 详情

**一句话**：在 `llm/stream` 上拦住思考的英文开头——整段丢弃、点名样本重采样，只把中文思考送给你。日文假名思考同样拦（v0.7.3），韩文谚文思考亦然（v0.7.4）。v0.8.0 全文终审：开头中文、正文英文的思考照样整段拦下重采样，不降智、不失真。v0.8.2 用本机 19360 条真实 reasoning 全文校准终审判据：汉字 ≥200 一律放行（绝对量护栏），否则要求零汉字英文句同时占字符 ≥50% 与行数 ≥70% —— 确定英文拦下 99.94%，确定中文误杀 0。附 v0.6.0 增量自动展开（流式展开/完成收起/不跳图标）、四标签中文思考控制台、斜杠命令与数据工具。

---

## 它解决什么

`reasoningEffort: max` 下，DeepSeek 的思考经常整段英文（`Let me…` / `I need…` / `The user…`）。
提示词能让它"答应"用中文，但管不住第一句；社区回放数据表明：**首句英文 → 81.1% 整段英文**，首句中文 → 只有 1.1% 跑偏。

本插件不依赖模型配合：**英文那一次尝试直接作废**，从流的第一段字符就开始判。

## 五个部分（v0.6.0）

| 部分 | 位置 | 作用 |
| --- | --- | --- |
| 闸门 | host `llm/stream` waterfall | 扣住 reasoning 开头 ≤ `probeChars` 干净字符 → 判 `cjk/latin/pending/exhausted`（假名/谚文主导判 latin，v0.7.3/0.7.4；汉字占比 < `cjkRatio` 不认中文，v0.8.0）→ `latin` 时 `iter.return()` 丢弃整次流并浅拷贝 options 重发（deep-frozen 不可原地改），重发指令分级点名（v0.7.3/v0.8.0）→ `cjk` 时挂起到块尾做**全文终审**（fullScan；v0.8.2 判据：跳过代码块、按换行与中文句末标点切句；汉字 ≥200 直接放行，否则要求零汉字英文句占字符 ≥50% 且占总行数 ≥70%、英文字母 ≥100 才判英文主导，正文未流出即可整段替换）→ 只透传放行的结果 |
| 自动展开 | client `MutationObserver` + `requestAnimationFrame` | v0.6.0 增量状态机：文本变化时 rAF 合帧立即展开（≈16ms），稳定 1800ms 视为完成并延迟 320ms 收起；click 冷却 260ms + programmatic 标记防图标跳动；用户手动收起后不再自动展开；`expandMode` 四模式（默认 `auto`）。命中 DOM 摘要回传 `probe.jsonl` |
| 控制台 | client `settings.section` + `settings.general.item` | 四标签（总览/设置/事件/工具）theme-token 界面：4 KPI + 24h/近7天分布 + 英文开场 Top + 按模型统计（含空思考率与重采样成功率，v0.7.3）+ 实时冷却；事件标签可展开被丢弃思考全文（keepDroppedSample 开启，v0.7.4）；常规设置页另有快捷开关 |
| 判定解释 | `judge.explain()` + `fullStats()` + `POST /judge` | 对任意文本同时给出「开头判定」（verdict + 中文理由 + 动作）与「全文终审」（v0.8.3：verdict + 汉字护栏判定 + 字符/行双占比 + `why`），可在控制台「工具」标签里现场测试判据 |
| 命令与数据工具 | host `commands.register()` + 8 条 HTTP API + `bin/report.mjs` | `/zh-thinking status\|on\|off` 免开界面切闸门；`/health` `/judge` `/export` `/clear` 支持体检、导出 JSON、归档清空事件；CLI 报告输出空思考块、终审拦截、按模型与近 7 天（v0.8.4） |

## 安全与成本

- 三条 fail-open：判不出、预算用完、重采样仍英文（`gave-up`）→ 原样放行，绝不吞回答；
- 熔断：连续 `breaker`(3) 次判死进 `cooldownMs`(10min) 冷却，期间不再丢弃重采样；
- 中文首句零额外请求（仅开头判定延迟，毫秒级）；英文首句多一次请求，被丢弃那次 token 不进对话；
- 全文终审默认开（v0.8.0）：中途转英文会被拦——只在 reasoning 块内多扣，正文与工具调用零改动，判中文后整块一次性放行；`fullScan: false` 一键退回只看开头；
- 终审误杀防线（v0.8.2，数据校准）：判据来自本机 19360 条真实 reasoning 全文（确定英文 = 汉字为 0 的 3444 条，确定中文 = 汉字 ≥400 的 3673 条）。核心是**汉字绝对量护栏** —— 汉字 ≥200 一律放行，任何字符占比都不能翻盘（中文长思考里贴代码/路径/工具输出会把占比压到 20% 出头）；占比判据要求字符占比与行占比**同时**过半，防止一段超长英文引用拖翻整段中文思考。实测：真英文拦下 99.94%，中文误杀 0（v0.8.0 与 v0.8.1 各误杀 114 条）。终审判死事件带 `fullWhy` 诊断（`why` / 汉字数与占比 / 英文句字符占比与行占比 / 切句数），误杀可就地取证；
- 模型返回**空思考块**（有 block-start 但无 reasoning-delta）v0.5.0 单列为 `empty-reasoning` 事件，不再混进 `inconclusive`；
- 熔断状态（连续的判死次数/冷却剩余）从闭包装进 runtime，控制台与 `/health` 实时可读；
- 不 import 任何 `@deepseek-ai/dsh-*`，全部依赖走宿主 loader。

## 实测（DSH 0.2.2-rc.5，`cn:deepseek-v4.1-flash`，max）

```
calls 180 / withReasoning 123 / ok 107 / ok-after-retry 1 / gave-up 0
首句中文率 87.0%  最终中文率 87.8%  丢弃 125 字符
```

## 配置

`enabled` `prompt` `gate` `command(true)` `probeChars(256，v0.9.0 起；原 64)` `minHan(3)` `maxAttempts(2)` `skipPurposes` `log` `stateDir` `autoExpand` `expandMode(auto|all|live|off，默认 auto)` `breaker(3)` `cooldownMs(600000)` `fullScan(true)` `cjkRatio(0.25)` `scanKeep(16384)` `dryRun(false，v0.10.0)`

面板保存值写 `<stateDir>/config.json`，优先级高于 `cordis.patch.yml`；除装配级开关外**下一次调用即生效**。

## v0.11.0 / v0.12.0 / v0.13.0 变在哪（三版都不改「拦什么」，改的是判据形态与可运维性）

**v0.11.0 — 判据换轨：head 只看有没有中文。**
撤掉 head 阶段的 `cjkRatio` 占比门槛（它随文本增长**非单调**：同一文本 168 字符处达标、175 字符处跌破 0.25，
而 `probe()` 采取「首次非 pending 即定论」，于是**判定结果依赖 chunk 切法**）。改成 `han >= minHan` 直接判 cjk，
单调、与分片无关；「几个汉字 + 大段英文」的套话掩护交给块尾 `fullStats`。另给零汉字分支补两个条件：
最小证据量 `MIN_HEAD_EVIDENCE=48` 与「不许有中文标点」（`（1855B）。` 这类信号不依赖汉字位置）。
实测：747 块误杀 3 条(0.40%) → **1 条(0.13%)**、丢弃字符 −89.5%，三个真实敏感块在 7 种分片下全部一致。

**v0.12.0 — 落盘截断 `truncateDropped`（默认关）。**
判死的英文思考会作为下一轮历史范例回灌（13.9 天累计 2,139,123 字符 = 被判英文的 44.4%）。开启后 reasoning-delta
不落盘、块尾正文换 `[已省略 N 字符英文思考]`。**实现要点**：截断必须做进 `drain()` —— `probe()` 判死后提前 return，
此时流还没到块尾，只改 buffered 会被随后的 drain 原样吐回来（实测 outChunks=1 但下游仍收到 8 个 delta）。

**v0.13.0 — 四项收口。**
① cooldown 直通路径也跑 probe，判英文时同样截断（M1 的最后一个洞）；
② D4 同轮多块漏检改为可度量：`drainWatching` 旁路监视后续 reasoning 块，判英文记 `late-latin`（原样透传不加延迟）；
③ 三重逃生开关 `enabled:false` / `DSH_ZH_THINKING_OFF=1` / `<stateDir>/off`，`apply` 事件记 `offReason`；
④ 真 A/B：`abProbeChars:[192,256]` 按调用序号交替，事件带 `arm`。

**没做的一件（D3）**：让 step 失败、交给宿主 `dsh-llm-retry` 原地重跑，从而不重跑整条 waterfall。
该机制在 `app.asar` 内，本机没有现成解包，**没有一手证据不动这条架构路径**（三条尝试样本见锚点 A-396）。
## v0.9.0 / v0.10.0 变在哪（这两版不改机制，改的是判据可信度与可观测性）

**v0.9.0 — 判据用真实语料标定。** 回放本机 13.9 天事件（40,992 条）与一个真实会话的 747 个 reasoning 块，发现 34 块（4.55%）正常中文技术思考被判英文丢掉。四处修掉：`probeChars` 64→**256**（"窗口用尽仍无汉字"是主要误杀出口）；`classify()` 补上 `fullStats()` 早有的汉字绝对量护栏（`FULL_HAN_GUARD=200`）；块尾判不出时交全文终审复核而不是直接放行；新增句级英文段判据（治"一句中文套话 + 一整段无中文标点的英文"）。结果：误杀 3 块 / **0.40%**，丢弃字符 −92.3%，真英文召回不降。

**v0.10.0 — 让判据可观察、可灰度、可归因。**
- `dryRun` 观察模式：判定照跑但不丢不重采不计熔断，事件写 `kind:"dry-run"` + `wouldDiscard`（本该丢多少字符）。改判据前先用真实流量看命中率，不必先赌。
- `whyCode` / `headCode`：head 与全文两阶段都有机器可读原因码（`han-guard / zero-han / english-lines / english-run / cjk-body / short` 与 `head-*` 五码），`/stats` 的 `byWhyCode` 直接分组。
- `order` 从硬编码 10250 改成运行时探测（`getSectionOrder()` 取宿主上界 + 1000）—— 原先只比上界高 50，宿主上调就静默错位。
- 句段判据加 `han < 100` 守卫：不再误杀「中文主体 + 一行英文引用」。
- 修 `gave-up` 不检查 `signal.aborted`：用户取消不再被算成「模型顽固」并推进熔断。
- 新增分片不变性测试：发现「同一段真实思考按 7 字符切片判中文、按 11 字符切片判英文」，根因是 `cjkRatio` 非单调 + 首次非 pending 即定论 —— 这条**还没修**，在 Roadmap 第一位。

## 命令与接口

```powershell
dsh plugin --profile desktop add github:xiaobu573040026/dsh-zh-thinking
/zh-thinking           # 会话内斜杠命令：status / on / off
node bin/report.mjs --last 10
npm test        # 172 个测试（含 v0.6.0 自动展开状态机 8 项）
```

`GET /health` · `GET /stats` · `GET /events?limit=N` · `GET|POST /config` · `POST /probe` · `POST /judge` · `GET /export` · `POST /clear`（均以 `/zh-thinking/api` 为前缀）

## 适用

DSH ≥ 0.2.2-rc.1，web 平台。需要 reasoning 的模型/路由；`reasoningEffort: off` 不介入。
