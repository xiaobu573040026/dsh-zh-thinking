# dsh-zh-thinking · 让模型**强制用中文思考**

> [!WARNING]
> ## 🔒 已归档 · 停止维护
>
> **本仓库已于 2026-12-13 归档（Archived），进入只读模式。**
> 不再接受 issue / PR / 功能请求，也不会再有新版本。最后版本：**v0.13.3**。
>
> 代码按 MIT 协议保持可读、可 fork、可自用。归档原因与「已验证 / 未验证」清单见 [ARCHIVE.md](ARCHIVE.md)。
>
> ⚠️ **一条必须带走的警告**：强制中文思考**有准确率代价**（三篇 2025 年独立实证，含 EMNLP 2025 Findings），
> 而本项目**从未测量过**这个代价。要用于生产决策，请先自己验。

> DSH（DeepSeekRuntime）插件。不是"提示它用中文"，而是**在流上拦**：模型第一句思考要是英文，那一次尝试直接丢掉、整段重新采样，只有中文思考才会被送到你眼前。
>
> 另外附赠两件小事：**自动展开思考**（不用每次都点开）、**中文思考面板**（看模型今天乖不乖）。

![status](https://img.shields.io/badge/status-archived%20%C2%B7%20no%20longer%20maintained-lightgrey.svg)
![license](https://img.shields.io/badge/license-MIT-blue.svg)
![version](https://img.shields.io/badge/version-0.13.3-green.svg)
![tests](https://img.shields.io/badge/tests-201%20passing-brightgreen.svg)
![dsh](https://img.shields.io/badge/DSH-%E2%89%A50.2.2--rc.1-blueviolet.svg)

---

## 🎯一句话

**给中文用户解决「模型用英文思考、你看不懂它在想什么」** —— 在 DSH 的流上拦，不靠提示词劝。

## 📑目录

- [🎯 一句话](#一句话)
- [这是什么](#这是什么)
- [快速开始](#快速开始)（装 + 验 + 开关，30 秒）
- [⏱️ 30 秒看懂](#30-秒看懂)
- [🏁 它做到了什么](#它做到了什么)
- [适配范围](#适配范围)
- [为什么"只写提示词"不行](#为什么只写提示词不行)
- [工作原理](#工作原理)
- [代价：强制中文思考不是免费的](#代价强制中文思考不是免费的)（**必读**）
- [📐 设计依据](#设计依据)
- [和已有的开源方案比](#和已有的开源方案比)
- [依据与可复现实验](docs/EVIDENCE.md)（判据凭什么这么定）
- [功能详解](#功能详解)
- [安装](#安装)
- [配置](#配置)
- [HTTP API](#http-api)
- [怎么确认它真的在生效](#怎么确认它真的在生效)
- [实测数据](#实测数据)
- [已知限制](#已知限制)
- [FAQ](#faq)
- [目录结构](#目录结构)
- [开发](#开发)
- [Roadmap](#roadmap)
- [License 与致谢](#license-与致谢)

---

## 🧩这是什么

DeepSeek 系模型在 `reasoningEffort` 拉满时，思考（reasoning / CoT）经常整段飘成英文，哪怕你明确要求"用中文思考"。中文模型说中文、英文模型说英文，本来没毛病，可一旦思考是英文：

- 你的中文提问被翻译成英文再推理，**中间的语义损耗不可见**；
- 想检查它有没有想歪，得先读一遍英文；
- 团队里英文不熟的人**根本没法审**它的推理过程。

社区最早的解法都是往系统提示词里塞一句"请用中文思考"。短期有效，长期不稳定——模型写着写着就切回英文，尤其是**第一个词**。

这个插件换了个位置下手：**提示词只是第一道便宜闸门，真正的强制放在 `llm/stream` waterfall 上**。

```
上游流 ──┬─ 扣住开头 chunk（先不往下游发）
         ├─ 攒够证据 → 判语言
         │     中文 → 放行（下游看到逐 chunk 相同的流）
         │     英文 → 整段丢弃（abort 这次上游流）+ 带硬指令重新发一次请求
         │             只把重采样后的流透传给下游
         └─ 判不出 / 预算用完 → fail-open（绝不吞掉回答）
```

一句话原理：**模型自己决定不了要不要中文，那就让"英文的那一次"根本到不了你面前。**

v0.6.0，五个功能，一个插件（界面重设计 + 功能扩展 + 丝滑自动展开）：

| 功能 | 侧面 | 一句话 |
| --- | --- | --- |
| 强制中文思考 | host | 扣住 reasoning 开头 ~256 字符判语言，英文就整段丢弃重采样 |
| 观察模式（dryRun） | host | v0.10.0：判定照跑但**不丢不重采**，只记「本该丢弃多少字符 + 原因码」，改判据前先用真实流量看命中率 |
| 自动展开思考 | client | v0.6.0 增量状态机：rAF 实时展开、完成收起、图标不跳；`auto` / `all` / `live` / `off` 四档 |
| 中文思考控制台 | client | **四标签页重设计**：总览 / 设置 / 事件 / 工具，theme-token 亮暗自适应 |
| 熔断（成本保护） | host | 连续判死 N 次进冷却，冷却期内不再丢弃重采样，避免翻倍烧 token |
| 斜杠命令 + 数据工具 | host/api | `/zh-thinking [status\|on\|off]` + 判定测试 / 事件导出 / 清空 |

---

## ⚡快速开始

```powershell
# 装（link 安装：改源码即生效，需要重启 DSH 重载）
dsh plugin --profile desktop add github:xiaobu573040026/dsh-zh-thinking

# 验：证明提示词段真的进了请求（不是只看自己的日志）
cd <插件目录>; node bin/doctor.mjs     # 退出码 0 = 已到达且是新文本

# 开关：面板「设置 → 中文思考」，或写 <stateDir>/config.json
#   truncateDropped: true   # 被判死的英文思考不落盘（v0.12.0）
#   dryRun: true            # 只观察不拦，用来评估判据（v0.10.0）
#   abProbeChars: [192,256]  # 真 A/B（v0.13.0）
# 停机：enabled:false / DSH_ZH_THINKING_OFF=1 / 删掉 <stateDir>/off
```

三个数字说明它现在处于什么状态：**747 块真实语料误杀 0.13%**、**真机 retry 率 7.28%→0.31%**、
**201 项测试、0 个 todo**。全部可在本机复现（见 [怎么确认它真的在生效](#怎么确认它真的在生效)）。

## ⏱️30 秒看懂

```mermaid
flowchart LR
  A[上游 reasoning 流] --> B{扣住开头 256 字符}
  B -->|判出中文| C[块尾全文终审]
  B -->|判出英文| D[整段丢弃 + abort 上游]
  D --> E[带被判样本重采样]
  E --> A
  B -->|判不出| C
  C -->|中文| F[一次性透传给下游]
  C -->|英文主导| D
```

三个数字：

| 指标 | 值 | 怎么验 |
|---|---|---|
| 📏 中文思考误杀率 | **0.13%**（747 块真实语料 1 条） | `scripts/verify-090.mjs` 回放 |
| 📏 真机 retry 率 | **7.28% → 0.31%**（v0.8.6 → v0.10.0） | `work/tmp/version-stats.mjs` |
| 📏 测试 | **201 项 / 0 失败 / 0 todo** | `node --test test/*.test.mjs` |

![中文思考控制台示意图](docs/screenshots/console.svg)

> 上图是**脱敏示意图**，不是真实截图 —— 真实界面含用户名与本机路径，按交付模板的隐私要求未上传。

## 🏁它做到了什么

> 三档：✅ 已达成 / ⚠️ 部分达成 / ❌ 未做。每档都给证据。

### ✅ 已达成

| 能力 | 证据 |
|---|---|
| 🧠 流内拦截 + 整段丢弃 + abort + 带样本重采样 | 集成测试 + 真机 `retry`→`ok-after-retry` 事件 |
| 🔍 四级判据（开头 / 汉字护栏 / 全文终审 / 句段） | 747 块语料回放：误杀 0.13%、真英文全拦 |
| 📊 判据是文本的函数（与 chunk 切法无关） | `test/v0100-fragment.test.mjs`：3 个真实块 × 7 种分片同判 |
| 🩺 注入到达可验证 | `bin/doctor.mjs` 退出码 0；段名 80 次 / few-shot 87 次 |
| 🔒 停机三法（加载失败也能关） | `enabled:false` / `DSH_ZH_THINKING_OFF=1` / `<stateDir>/off`，测试 3 条 |
| 📊 落盘截断（判死的英文不回流） | `truncateDropped`，测试 6 条；cooldown 路径也覆盖 |

### ⚠️ 部分达成

| 能力 | 到哪一步 | 缺什么 |
|---|---|---|
| 🔍 同轮多 reasoning 块覆盖 | 旁路监视已能记 `late-latin` | **没做真拦** —— 拦需要扣留到流结束，拿延迟换覆盖，先量了再决定 |
| 📊 真 A/B | `abProbeChars` 已可交替、事件带 `arm` | 只能按调用序号分流（拿不到稳定 sessionId），同一会话内会交替 |
| 🔒 误杀取证 | `whyCode`/`headCode`/`fullWhy` 全落盘 | 仍有 1 条残余误杀（T6S6，han=49），再压需按句滚动判定 |

### ❌ 未做（不许空着）

| 项 | 为什么没做 |
|---|---|
| ⚖️ **准确率代价测量** | 三篇 2025 实证都说强制同语言推理会降准确率，我们**一次都没测**。要 60~100 题 × 2 种设置，需单独授权 |
| 🔗 D3 请求链不重跑 | 需宿主 `dsh-llm-retry` 契约，机制在 `app.asar` 内、本机无解包（3 条尝试样本见锚点 A-396） |
| 🩺 GUI 渲染验证 | `truncateDropped` 的摘要块渲染只能人工看 |

## 🧷适配范围

这插件**只能在 DeepSeekRuntime（DSH）里跑**，它不是独立的模型服务，也不是通用的 OpenAI 代理中间件——它挂的是 DSH 宿主提供的 `llm/stream` waterfall。

| 项目 | 说明 |
|---|---|
| 宿主应用 | **DeepSeekRuntime（DSH）** 桌面版 / 自建 Web 托管（本项目配套的 [dsh-web-host](https://github.com/xiaobu573040026/dsh-web-host) 也可以） |
| 实测版本 | **DSH `0.2.2-rc.5`**（2026-11-28，Windows 11 + Node 24.16，provider `workbuddy` / 模型 `cn:deepseek-v4.1-flash`，`reasoningEffort: max`） |
| 声明支持 | `engines.dsh: >=0.2.2-rc.1 <0.3.0-0` —— 0.3.0 起加载器与 `llm/stream` 契约可能有破坏性变更，**未验证** |
| 依赖的宿主能力 | `llm/stream` waterfall、`systemPrompt.section()` / `.context()`、`webServer.register()`、`commands.register()`（可用则注册斜杠命令，失败不影响主功能）、client `slots` 与 `styles.insert()` |
| Node | ≥ 20（实测 24.x） |
| 平台 | Windows / macOS / Linux 均可（纯 JS，无原生模块）；**面板与自动展开**要有 Web 前端（桌面版与浏览器版都有） |
| 不需要 | 不需要额外的模型 API、不需要联网授权、不需要改 DSH 安装目录 |

**怎么查自己的版本**：桌面版 `设置 → 关于`；命令行 `dsh --version`；或在仓库里看 `~/.dsh/profiles/<profile>/package.json` 里 `@deepseek-ai/dsh-base` 的版本号。

> 宿主升级到 `0.3.x` 后如果面板不出现、或思考不再被拦，先看 [怎么确认它真的在生效](#怎么确认它真的在生效) 里的 `events.jsonl`，再对照本表判断是不是契约变了。

---

## ❓为什么"只写提示词"不行

这不是我的主观判断，而是社区回放实测的结果（[dsh-zh-yayan](https://github.com/ArthurZhu1992/dsh-lang-rule) 公布的 n=264 / n=80 样本）：

| 情形 | 整段被英文主导的比例 |
| --- | --- |
| 无插件 | 28.0%（首句英文） |
| 首句**英文** | **81.1%**（60/74） |
| 首句**中文** | **1.1%**（2/190） |

**首句是唯一强预测因子。** 首句一旦英文，八成以上整段就是英文；首句中文，几乎不会跑偏。

提示词能"劝"首句，但劝不动的时候你没有任何手段——那一次请求照样跑完，你照样读英文。把闸门放到流上，才能让"劝不动的这一次"**整段作废**，代价只是一次重采样。

同理，另两个细节决定了"提示词方案"的实际效果上限：

- **system 之后还插着大量 user 文本**（runtime-context 快照、团队分派模板，实测 15k+ 字符），所以「把规则写在 system 末尾」并不等于写在**请求整体末尾**，recency 效应打折；
- **子会话**（subagent）的首句英文率显著高于主会话（32.5% vs 10.9%），而很多插件只往主会话注入提示词。

本插件不跟这些细节较劲——它不依赖模型配合。

---

## 🧠工作原理

### 1. 判语言（`lib/judge.js`，纯函数）

先剥掉噪声：代码块、行内代码、URL、`C:\` 与 POSIX 路径、`0x` 十六进制、纯数字、标点。
然后数窗口内的汉字数、英文词数、ASCII 字母数与「干净字符数」。

判定顺序：

| 条件 | 结论 | 动作 |
| --- | --- | --- |
| 谚文 ≥ `minHan` 且谚文 > 汉字（韩文思考，v0.7.4） | `latin` | 丢弃 + 重采样 |
| 假名 ≥ `minHan` 且假名 > 汉字（日文思考，v0.7.3） | `latin` | 丢弃 + 重采样 |
| 汉字 ≥ `minHan` **且汉字占比 ≥ `cjkRatio`**（默认 3 个 + 25%，v0.8.0） | `cjk` | 放行——但 `fullScan` 开启时**挂起到块尾终审**（见下） |
| 纯英文（0 汉字 + ≥6 英文词 + ≥24 字母） | `latin` | 丢弃 + 重采样 |
| 窗口耗尽仍无结论（`exhausted`）或判不出（`pending`） | — | 放行（fail-open，绝不卡死思考流） |

**全文终审（v0.8.0，默认开）**：`cjk` 判出后思考块尚未流出任何正文——插件继续扣住 chunk 直到 `block-end(reasoning)`，此刻整段思考都在缓冲区里，用 `fullVerdict()` 对全文再判一次（v0.8.2 判据：跳过围栏代码块，按换行与中文句末标点切句；汉字 ≥200 一律放行，否则要求「零汉字、≥6 英文词」的句子占正文 ≥50% 且占总行数 ≥70% → 英文主导）→ 整段丢弃重采样（事件记 `stage: "full"`）。这补掉了 v0.7.x 的最大漏洞：**开头摆几个中文字、正文全程英文**的思考照样被拦。判为中文 → 一次性放行整块，正文无残缺、无重复。重采样指令也分两级（`retryHint(sample, stage)`）：开头判死说"以英文开头"，终审判死说"中途大段转成了英文，不允许只开头摆几个中文字"。

典型结果：`"思考Quoting mangled. Let me write a small .sh"` → 汉字只有 2 个（"思考"），英文词 7 个 → `latin`；`"我先看下这个报错"` → 汉字 7 个 → `cjk`；`"好的，我来分析。Let me first check the schema and then examine all the API endpoints…"` → 按句切分后英文句占正文 95% → 终审判 `latin`（v0.8.0 前会被放行）；`"我需要先修 stats.js 的自增，问题是 stats.fullRetries 这个变量不存在…"` → 每个句子都含大量汉字 → 终审放行（v0.8.0 曾因汉字占比 23% 误杀）；`我需要基于当前状态给用户最终答复…` 这类一万多字符、满屏路径与命令的中文长思考（汉字 366 个、字符占比 52%）→ 汉字护栏直接放行（v0.8.1 曾把这类样本判死，v0.8.2 修正）。

### 2. 闸门（`lib/index.js`，`llm/stream` waterfall）

```ts
ctx.on("llm/stream", (options, next) => enforce(options, next))
```

- 扣住开头 chunk：`block-start(reasoning)` → 记 index；`reasoning-delta` → 攒文本跑判定；reasoning 结束或**任何非 reasoning 块**出现 → 立即放行（fail-open，绝不扣住可见输出）。
- **全文终审（v0.8.0）**：判成 `cjk` 时不立即放行——继续扣到 `block-end(reasoning)`（此刻全文都在缓冲区，正文一字未流出），对全文做终审（v0.8.2 判据：汉字护栏 + 字符占比与行占比双门槛）；英文主导 → 整段丢弃重采样，中文 → 块尾一次性放行。`fullScan: false` 可退回 v0.7.x 的"只看开头"行为。
- 判成 `latin` 且还有预算：`iter.return()` 中断这次上游流 → 浅拷贝一份 `options`、把硬指令追加到 `system`（v0.7.3 起硬指令会**点名被丢弃思考的英文开头样本**，针对性反馈比泛泛禁令的重采样成功率更高）、**重新起一次请求** → 只把重采样后的 chunk 透传给下游。
- 重发时挂 `Symbol.for("dsh-zh-thinking.re-entry")` + `AsyncLocalStorage` 双重防重入——否则会自己拦自己，无限递归。
- 宿主给 agent-loop 的请求是 **deep-frozen** 的（直接改会抛），所以必须克隆对象，不能原地改。

> 这一段是整个项目唯一有技术难度的地方：waterfall 里"丢流 + 重发 + 只透传第二次结果"，还要保证 usage / tool-call / finish 的语义不被破坏。

### 3. 熔断

模型如果就是不服（连续 `breaker=3` 次判死），继续每轮重采样只会让 token 翻倍。所以连续判死到阈值后进 `cooldownMs=10min` 冷却：冷却期内正常调用、正常出结果，只是**不再丢弃重采样**。一次 `ok` 就把计数清零，不会误伤偶发英文。

---

## 🔍判据是怎么被真实语料逼着改的（v0.9.0 → v0.11.0）

这一节不是功能清单，是**四次自我纠错**。判据不是设计出来的，是被自己 4 万条真实事件打出来的。

**第一次：误杀率 4.55% → 0.40%。** 把本机 13.9 天的 `events.jsonl`（40,992 条事件）和一个真实会话的
747 个 reasoning 块回放给 `lib/judge.js`，发现 34 块（4.55%）**正常中文技术思考被判成英文丢掉**——
全是含路径、配置项、代码标识符的中文。根因是三处叠加：探测窗 64 字符太短（"窗口用尽仍无汉字"成了主要出口）、
`classify()` 缺 `fullStats()` 早有的汉字护栏、块尾判不出时直接放行。v0.9.0 逐条修掉，误杀 3 块 / 0.40%，
丢弃字符 −92.3%，真英文召回不降。

**第二次：84.6% 的丢弃是「有汉字却判 latin」。** 同一批事件里 2,696 条真实 retry，其中 2,279 条
（84.6%）是「汉字 ≥3 却判英文」——它们丢弃了 4,765,656 字符，占全部丢弃量的 98.5%。
这直接推翻了「判据不够严」的直觉：问题从来不是太松，是**太严且严错了地方**。


**第三次：判据原来不是「文本的函数」。** 加完分片不变性测试才发现：同一段真实思考，按 7 字符切片判「中文」、
按 11 字符切片判「英文」。三个根因叠在一起 —— ①`cjkRatio`（汉字占正文比）随文本变长**非单调**，
同一文本在 168 字符处占比达标、175 字符处跌破阈值；②零汉字分支没有任何最小证据量，于是
「路径被剥掉、汉字还没进来」的空窗期被当成英文；③零汉字分支也不看中文标点，
而 `（1855B）。` 这种信号恰恰不依赖汉字出现的位置。

v0.11.0 的修法是一句话：**head 只回答「有没有中文」，占比交给块尾全文终审。**
`han >= minHan` 直接判中文（汉字只增，条件单调），加上「最小证据量 48」与「必须没有任何中文标点」
两个条件，判据终于只依赖文本本身。结果：747 块语料误杀 **0.40% → 0.13%**、丢弃字符 −89.5%、
真英文召回不变，三个真实敏感块在 **7 种分片下全部一致**。


**第四次：我们从没测过「强制中文」的代价。** 前三次都在打磨判据的精度，从没问过「这个插件让答案变差了吗」。
2026-12-13 检索文献才发现三篇独立实证都指向同一个方向：强制用用户语言推理会提升可读性与可审计性，
但降低答案准确性，而且**数学这类长链任务差距更大** —— 恰好是本插件的常用场景。
我们至今**一次都没测过**这个代价。详见上面「[代价](#代价强制中文思考不是免费的)」一节。
这是本插件最大的未验证项，也是它的定位依据：你可以选可读性，但要付这个代价。

顺带修掉的一个真实 bug：`gave-up` 分支从不检查 `signal.aborted`，用户点取消会被算成「模型顽固」
并推进熔断计数（`retry` 分支从第一版就有这个守卫，`gave-up` 一直没有）。现在取消记 `aborted`，不算熔断。

## ⚖️代价：强制中文思考不是免费的

这不是我们的猜测，是 2025 年的实证结论：

- **EMNLP 2025 Findings**《When Models Reason in Your Language》[arXiv:2505.22888](https://arxiv.org/abs/2505.22888)：
  > "Prompt based interventions that force models to reason in the user's language **improve readability and
  > oversight but reduce answer accuracy**, exposing an important trade off."

  即：用提示词强制模型用用户语言推理，**提升可读性与可审计性，但降低答案准确性**。论文还说用 100 条样本
  做定向后训练能缓解这个错配，但**仍有准确性损失残留**。

- **arXiv:2505.17407**《Language Matters》[链接](https://arxiv.org/abs/2505.17407)：
  > "When constrained to reason in the same language as the input, model performance declines,
  > **especially for low-resource languages**. In contrast, reasoning in high-resource languages
  > generally preserves performance."

  即：被约束用输入语言推理时性能下降，**低资源语言尤其明显**；用高资源语言通常能与原文持平。

- **arXiv:2508.14828**《Long Chain-of-Thought Reasoning Across Languages》[链接](https://arxiv.org/abs/2508.14828)
  —— 这条**我们曾经误引过**（写成"目标语言推理不劣于英语"，2026-12-13 已更正）。原文摘要：

  > "scaling reasoning model size improves multilingual task performance in **En-CoT**, but
  > **Target-CoT performance lags behind**. **This gap widens for tasks requiring long, multi-step
  > CoTs such as mathematical reasoning.**"

  即：用目标语言推理**落后**于英文推理，且**数学这类长链任务差距更大** —— 恰好是本插件的常用场景。

三条合起来给本插件的定位：**中文是高资源语言，代价小于低资源语言，但不是零**。
本插件做的是「可读性 / 可审计性优先」的取舍 —— 你换来的是能读懂模型在推什么、能审它的推理，
付出的是可能的一点点准确率。

### 我们没测过这个代价（本插件最大的未验证项）

判据精度我们测了（747 块误杀 0.13%），但「强制中文后答案是否更差」**一次都没有测过**。
要测就是：固定任务集（MMMLU 中文子集 / MATH-500）× 两种设置（允许英文思考 / 强制中文）× 对比准确率。
这条已排在 Roadmap 第一位，也是本 README 里唯一一处「我们知道有问题但还没量出来」的地方。

**如果你要的是最高准确率，请关掉本插件**（`/zh-thinking off` 或 `gate: false`）；
**如果你要的是能看清模型在想什么**，代价就在这里，你自己权衡。

> 生态里 44 家同类插件，写这个 trade-off 的只有本家 —— 不是因为我们更诚实，
> 是因为这个代价在 2025 年才被论文量化出来，而多数插件停更在提示词层。

## 📐设计依据

> 每条设计判断 → 依据（可溯源）→ 我们落地成什么。

| 设计判断 | 依据（可溯源） | 我们落地成什么 |
|---|---|---|
| 强制只能放在流上，提示词劝不动 | dsh-zh-yayan 实测 n=264/80：首句英文 → 81.1% 整段英文；首句中文 → 1.1% | `llm/stream` waterfall + 扣开头判语言 |
| 拦开头就够，不必扣全文 | 同上（首句是唯一强预测因子） | 默认只扣 ≤256 字符，块尾才做全文终审 |
| 判不死就放行（fail-open） | 本机 19,360 条真实 reasoning 标定：误杀代价 >> 漏放代价 | 全部判据「判不出 → release」 |
| 汉字 ≥200 一律放行 | 本机语料：汉字≥400 的中文长思考被旧判据误杀 114 条 | `FULL_HAN_GUARD=200` |
| head 只看「有没有中文」 | 实测 A-382：占比判据非单调，判定会依赖 chunk 切法 | v0.11.0 判据换轨 |
| 零汉字判死需要中文标点证据 | 真实样本 T10S205：路径被剥走后汉字未出现，空窗期被误判 | `cjkPunct === 0` 条件 |
| 落盘内容决定下一轮 | @laurent928 观察：DSH 把历史 thinking 原样发回，退化思考会越滚越大 | `truncateDropped`（默认关） |
| 冷却期不宜照抄别人的结论 | 我们实测 retry 间隔 p50=124s 不成串（外部是「空转」判据，成串） | 保留 breaker/cooldown |
| 生态 44 家里只有 1 家验注入到达 | dsh-zh-yayan `tools/firststep-gate.mjs` | `bin/doctor.mjs` 解码会话回读 |

完整对照（106 条目 / 44 包逐行表 / 26 家精读）：`work/dsh-plugin-survey/COMPARE.md`。

## 🆚和已有的开源方案比

社区已经有几个同类插件，都是 DSH 插件、都值得尊敬。差别在**强制发生在哪一层**：

| 维度 | [dsh-thinking-language](https://github.com/qingmomo233/dsh-thinking-language) | [dsh-chinese-thinking](https://github.com/DevilSpiderX/dsh-chinese-thinking) | [dsh-zh-yayan](https://github.com/ArthurZhu1992/dsh-lang-rule) | [dsh-language-guard](https://github.com/58fly/dsh-language-guard) | **本插件** |
| --- | --- | --- | --- | --- | --- |
| 手段 | 系统提示词 + 设置页选语言 | 提示词 + 只读检测 + **下一次**请求强化 + 可选事后翻译 | 五个提示词通道（head/mid/tail/context） | 工具文档后重申 + 周期提醒 | **提示词 + `llm/stream` 丢流重采样** |
| 当前回合就生效 | 否（新会话） | 否（下一次请求） | 否（提示词） | 否 | **是（当前这次请求内）** |
| 英文那一次会不会到你眼前 | 会 | 会 | 会 | 会 | **不会（整段丢弃）** |
| 子代理 / 子会话 | 取决于注入范围 | 记录子会话偏弱 | 有 subagent 通道 | 明确跳过 | **统一（闸门在 llm 层）** |
| 成本 | 0 | 0（不开翻译） | 0 | 0 | 中文首句 0 额外请求；英文首句 +1 次请求 |
| 自动展开思考 | — | — | — | — | **有** |
| 统计面板 | — | — | — | — | **有**（含 24h 分布） |
| 成本熔断 | — | — | — | — | **有** |

诚实说明：本插件的思路**站在前面几个项目的数据上**（尤其 zh-yayan 的"首句是唯一强预测因子"），如果只需要"劝一劝 + 零成本"，它们更合适；如果你受够了"劝不动的那些次"，就换本插件。

每个判据、每个阈值是怎么定下来的（19360 条真实思考全文、五次形制对照、两个反例实验、以及诚实的"还没解决清单"），见 [docs/EVIDENCE.md](docs/EVIDENCE.md)。

---

## 📚功能详解

### 1. 强制中文思考（host）

见上面流程图。所有事件落到 `<stateDir>/events.jsonl`，一行一个 JSON，`node bin/report.mjs` 直接出人话统计。

### 2. 自动展开思考（client）

宿主**没有**暴露 reasoning 的折叠状态（client 服务里只有 layout/locale/sessions/slots/theme/timer/...，没有任何"展开/收起"API），所以客户端半用最小侵入方式读折叠头 DOM。v0.6.0 把"每 120ms 全页扫一遍"换成了一套**增量状态机**，借鉴 Cursor 的 `ReasoningRow`、nexus-ui 的 `Reasoning` 与 opencode 的 `auto` 模式：

- **增量接管**：`MutationObserver` 只在子节点新增 / 文本变化时入队，`requestAnimationFrame` 合帧处理（约 16ms 级），不再 120ms 全页扫描——打开对话几乎是"思考一出现就展开"，不会再等好几秒；
- **流式判定**：宿主没给流式事件，用"折叠头文本是否还在变化"推断——`ACTIVE_WINDOW_MS=1800` 内有变化视为"正在思考"→ 展开；文本稳定超过该窗口视为"思考完成"；
- **完成收起**：`auto` 模式下思考完成后延迟 `SETTLE_GRACE_MS=320` 自动收起成一行摘要，**已完成的历史轮次不再强行展开**，回看不被打扰；
- **图标不跳**：同一节点的 click 有 `CLICK_COOLDOWN_MS=260` 冷却、最多 `MAX_RETRY_CLICK=4` 次补点（被 React 回退时），我们自己的 click 记入 `programmatic` 集合，和用户点击区分；
- **用户覆盖优先**：用户手动收起过的块记 `userClosed`，之后不再自动展开；用户正在手动操作（`userClickAt`）时自动展开让路；
- **前缀锚定**：只对折叠头文本以 `思考 / 深度思考 / 思维 / 推理 / Thinking / Reasoning` **开头**的节点动手（避免误伤会话标题、分组标题）；
- **可观测**：每次命中 `POST /zh-thinking/api/probe` 写进 `probe.jsonl`，选择器按实测校准不靠猜；宿主改 UI 后贴 `probe.jsonl` 给开发者即可修。

`expandMode`（**默认 `auto`**）：

| 值 | 行为 |
| --- | --- |
| `auto` | 流式展开、完成收起，用户手动优先（推荐，v0.6.0 默认） |
| `all` | 历史+实时都保持展开（v0.5.x 旧行为，向后兼容） |
| `live` | 只展开当前正在生成的最后一个思考块 |
| `off` | 完全不自动展开 |

### 3. 中文思考控制台（client，v0.5.0 重设计）

设置页「中文思考」**四个标签页**，每 5 秒刷新；全部用 DSH `--dsw-alias-*` 主题 token，亮色/暗色主题自动适配（再也不是写死的深色卡片）。

| 标签 | 内容 |
| --- | --- |
| **总览** | 四张 KPI 卡（拦下的英文 / 首句即中文率 / 最终中文率 / 丢弃字符）+ **24 小时分布** + **近 7 天趋势**两张柱状图（柱高=调用量，色=中文率：绿 100% / 黄 ≥50% / 红更低）+ 英文开场 Top 榜 + **按模型统计**（provider/model 分组的调用数与中文率） |
| **设置** | 可折叠分组：强制闸门（gate / prompt / command / fullScan 全文终审 / dryRun 观察模式）、自动展开（开关 + auto/all/live/off 四模式）、判定参数（probeChars / minHan / maxAttempts / cjkRatio 密度阈值 / scanKeep 终审上限）、熔断与日志（breaker / cooldownMs 秒 / 实时连续判死与冷却剩余 / log）——**保存后下一次模型调用即生效，不用重启** |
| **事件** | 最近 30 条关键事件（重采样 / 熔断 / 成功 / 异常），按类型着色，带时间与样本；全文终审拦截的事件额外带「终审」角标与诊断行（汉字数/汉字占比/纯英文句字符占比/行占比 + 判定理由，v0.8.4） |
| **工具** | **判定测试**（粘一段文本同时看「开头判定」与「全文终审」两个结论 + 理由，零模型调用，v0.8.3）、**导出全部事件 JSON**、**清空事件日志**（二次确认，自动归档） |

管理面板里的开关控件与 DSH 原生设置样式一致（无描边胶囊开关按钮，`role="switch"`）。所有开关保存后下一次调用即生效（插件每秒最多重读一次 `config.json`）。

### 4. 熔断

见[工作原理 3](#3-熔断)。事件里记一条 `cooldown`，面板和 `report.mjs` 都能看到。

---

## 📦安装

要求 **DSH ≥ 0.2.2-rc.1**（在 `0.2.2-rc.5` 上实测）。

### 方式 A：从 GitHub 装（推荐）

```powershell
dsh plugin --profile desktop add github:xiaobu573040026/dsh-zh-thinking
```

或直接告诉 DSH 里的助手：「用插件管理器安装 `github:xiaobu573040026/dsh-zh-thinking`」。

### 方式 B：本地源码

```powershell
# 想改代码就让 DSH 直接引用源码目录（junction，改动即时生效）
dsh plugin --profile desktop add link:D:/Repos/dsh-zh-thinking
# 只想用（拷贝安装）
dsh plugin --profile desktop add file:D:/Repos/dsh-zh-thinking
```

> `file:` 是**拷贝**，源码改动不会同步，而且 pnpm 重装会清掉包目录里的状态文件；
> `link:` 会把 `node_modules/<包名>` 做成 junction 指向源码目录，改完重启即可。

### 装完重启一次

新 bundle 需要重新加载 profile。重启后：

1. 设置页出现「中文思考」面板 → 说明 client 半加载成功；
2. `<插件目录>/.state/events.jsonl` 出现 `apply` → 说明 host 半加载成功；
3. 随便发一句话，`events.jsonl` 出现 `ok` / `no-reasoning` → 说明闸门真的在流水线上。

---

## ⚙️配置

`cordis.patch.yml` 的 `config` 是默认值；面板保存的值写进 `<stateDir>/config.json` 并**覆盖它**（所以 UI 开关不会重启回弹）。

| 键 | 默认 | 含义 |
| --- | --- | --- |
| `enabled` | `true` | 总开关 |
| `prompt` | `true` | 注入 order=10250 的中文思考小节（便宜的第一道闸门） |
| `gate` | `true` | 是否在 `llm/stream` 上强制校验。关掉 = 退化成普通提示词插件 |
| `probeChars` | `256` | 攒够多少个干净字符仍无结论就放行（**v0.9.0：64→256**。真实语料标定：64 时 747 块中文思考误杀 34 块 / 4.55%，256 时 3 块 / 0.40%；真英文在 29–35 字符就被拦下，加大窗口不增加英文检出延迟） |
| `minHan` | `3` | 窗口内出现几个汉字即判为中文 |
| `maxAttempts` | `2` | 总尝试次数（含第一次）；`1` = 不重采样 |
| `skipPurposes` | `[]` | 这些 purpose 的调用不校验 |
| `log` | `true` | 事件写 `<stateDir>/events.jsonl` |
| `stateDir` | `<包目录>/.state` | 状态目录；`DSH_ZH_THINKING_STATE` 可覆盖 |
| `autoExpand` | `false` | 客户端自动展开思考（**v0.7.2 起默认关闭**，避免与其他思考处理插件冲突；面板可开） |
| `expandMode` | `auto` | `auto` 流式展开/完成收起（默认）/ `all` 历史+实时 / `live` 仅最新 / `off` 关闭 |
| `breaker` | `3` | 连续判死几次后进冷却 |
| `cooldownMs` | `600000` | 冷却时长（10 分钟） |
| `command` | `true` | 注册 `/zh-thinking [status\|on\|off]` 斜杠命令 |
| `keepDroppedSample` | `false` | **隐私开关（v0.7.4）**：开启后 retry/熔断事件额外存被丢弃思考的全文（≤4096 字符），仅供面板"事件"标签展开查看；关闭时只存 160 字符摘要 |
| `fullScan` | `true` | **全文终审（v0.8.0）**：中文判出后不立即放行，继续扣到整个 reasoning 块结束，对全文做句级英文占比终审——专拦"开头几句中文、正文大段英文"；代价是多扣几百到几 KB 的 token 延迟（块尾一次性下发，不增加请求数）。终审判死的事件带 `fullWhy` 诊断（汉字数与占比、英文句占比与行占比、切句数），误杀可取证 |
| `cjkRatio` | `0.25` | **已退役（v0.11.0）**：head 阶段不再看占比（占比随文本增长非单调，会让判定依赖 chunk 切法，见 A-382）。参数保留只为兼容旧配置与面板滑块；改它不会改变任何判定 |
| `scanKeep` | `16384` | 全文终审的累计窗口上限（字符），超出按已有文本判定 |
| `watchLateBlocks` | `true` | **D4 旁路监视（v0.13.0）**：放行后继续把后续 reasoning 块在块尾判一次，判成英文就记 `late-latin`（原样透传、不加延迟）。「首段中文第二段英文」的漏放从此可度量 |
| `abProbeChars` | `null` | **真 A/B（v0.13.0）**：形如 `[192, 256]`，按调用序号奇偶交替 `probeChars`，事件带 `arm` / `armProbeChars`。默认关 |
| 三重关闭开关 | — | **v0.13.0**：`enabled:false` / 环境变量 `DSH_ZH_THINKING_OFF=1` / 文件 `<stateDir>/off`。加载失败时也能关；`apply` 事件记 `offReason` |
| `truncateDropped` | `false` | **落盘截断（v0.12.0）**：判死的英文思考不再原样落盘（否则下一轮模型会把它当范例）。开启后 reasoning-delta 全部丢弃、块尾正文换成 `[已省略 N 字符英文思考]`，正文/工具块不动。默认关：这是行为变更，先给开关 |
| `dryRun` | `false` | **观察模式（v0.10.0）**：判定照跑、结论照记，但**不丢弃、不重采样、不计熔断**；事件写 `kind:"dry-run"` + `wouldDiscard`（本该丢弃的字符数）+ `whyCode`。改判据前用它拿真实流量看命中率与误杀率——生态里 16/80 家有这个能力，本插件 v0.9.0 之前没有 |
| `whyCode`（事件字段） | — | **机器可读原因码（v0.10.0）**：`han-guard / zero-han / english-lines / english-run / cjk-body / short`，head 阶段另有 `head-hangul / head-kana / head-zero-han / head-window-spent / head-latin`；`/stats` 的 `byWhyCode` 直接按它分组，不再靠正则匹配中文文案 |

> 面板里改的 `gate` / `autoExpand` / `expandMode` / 判据参数**下一次模型调用即生效**；
> `enabled`、`prompt`、`stateDir` 这类装配级开关需要重启。

---

## 🔌HTTP API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/zh-thinking/api/stats` | `{ok, version, stateDir, config, runtime, stats}`（v0.5.0 加实时熔断 `runtime`） |
| GET | `/zh-thinking/api/events?limit=N` | 最近 N 条事件（1..200） |
| GET/POST | `/zh-thinking/api/config` | 读/写配置（POST 只接受白名单键） |
| POST | `/zh-thinking/api/probe` | 客户端上报 DOM 摘要，追加 `probe.jsonl` |
| GET | `/zh-thinking/api/health` | 健康检查：版本、stateDir、runtime、闸门状态（v0.5.0 新增） |
| POST | `/zh-thinking/api/judge` | `{text}` → 开头判定 verdict + 解释 + 计数，另带 `final`（全文终审对象，v0.8.3）；零模型调用 |
| GET | `/zh-thinking/api/export` | 下载全部事件的 JSON（v0.5.0 新增） |
| POST | `/zh-thinking/api/clear` | `{confirm:true}` 归档并清空事件日志（v0.5.0 新增） |

跨站 `Origin` 一律 403（`sameOrigin` 检查）；`probe.jsonl` 超过 2MB 自动轮转成 `.1`。`/clear` 不带 `confirm:true` 返回 400，清空前自动归档为 `events.clear-<时间戳>.jsonl`。

```powershell
# 最容易的验证方式：浏览器直接打开（v0.5.0 可试 /health 与 /export）
# http://127.0.0.1:<你的 DSH 端口>/zh-thinking/api/stats
# http://127.0.0.1:<你的 DSH 端口>/zh-thinking/api/health
```

---

## 🩺怎么确认它真的在生效

```powershell
cd <插件目录>
node bin/doctor.mjs               # 自检：插件的提示词段到底有没有进到模型请求里（v0.10.0）
npm test                          # 177 个测试（+2 todo）：判定 / 闸门 / 配置优先级 / 统计 / API / 客户端 / doctor
node bin/report.mjs --last 10     # 真实运行统计：重采样率、最终中文率、空思考块、终审拦截、按模型分布、近 7 天、Top 榜
```

### `doctor`：证明「注册成功」不等于「进了请求」

生态里 44 家同类插件只有 1 家做这件事。做法很朴素：**解码真实会话日志，在请求的 system 文本里搜自己的段**，
而不是翻自己的 `events.jsonl` 说"我注册成功了"——因为 preset 装配可能重写 sections（有人实测被别的插件整段抹掉）、
宿主也可能调 `suppressRuntimeContext()`，这两件事在插件自己的日志里都看不出来。

```text
$ node bin/doctor.mjs
dsh-zh-thinking doctor
  装的是      : v0.10.0（apply @ 2026-12-12T16:20:50.827Z）
  闸门参数    : probeChars=256 minHan=3 cjkRatio=0.25 fullScan=true dryRun=false gate=true

  会话        : session-a8a61103-f151-4ad5-a3f8-b9461db8ba84
    帧/字符   : 653 帧（坏 0，帧内碰撞合并 0） / 4966408 字符
    段名命中  : 62 次（zh-thinking:language）
    尾部特征  : 65 次（旧版也有）
    few-shot  : 77 次（v0.10.0 新增）
    黑名单    : 37 次
    判定      : 已到达（v0.10.0 新文本）

结论：注入到达，且用的是 v0.10.0 新文本。
注意：doctor 只能证明「文本进了请求」，不能证明「模型照做了」——后者只能看 events.jsonl 的 retry 率。
```

三种判定各自的含义与下一步：

| 判定 | 含义 | 下一步 |
| --- | --- | --- |
| 已到达（v0.10.0 新文本） | 段在请求里，且是当前版本的文本 | 正常。想看强制效果就查 `events.jsonl` 的 retry 率 |
| 已到达（旧文本） | 改了提示词但宿主没重启（ESM 已缓存） | 重启 DSH；本插件 `lib/*.js` 改动不会热更 |
| 未到达 | 段被别的插件抹掉 / preset 重写了 sections / 宿主抑制了 runtime context | 先查 `prompt: true`，再看有没有 preset 重写，最后看 `suppressRuntimeContext()` |

`--session <zstd>` 指定会话文件，`--all` 扫最近 5 个，`--json` 给机器读；退出码 0 = 已到达且是新文本，1 = 未到达或旧文本，2 = 没有会话可查。

`events.jsonl` 里认这几种事件：

| 事件 | 含义 |
| --- | --- |
| `apply` | 插件被宿主加载（含生效配置与环境探测） |
| `ok` | 首句即中文，原样放行 |
| `retry` → `ok-after-retry` | 英文被丢弃、重采样成功（**这就是"强制"生效**） |
| `gave-up` | 重采样后仍英文，fail-open 放行（不吞回答） |
| `no-reasoning` | 该路由没有 reasoning，插件不介入 |
| `inconclusive` | 有 reasoning 但判不出（开头是代码/路径），保守放行 |
| `empty-reasoning` | 有 reasoning 块但内容为空（模型返回空思考，v0.5.0 单列，避免混进 inconclusive） |
| `cooldown` | 熔断生效，本轮不重采样 |

`retry` / `gave-up` 事件的 `discarded` 字段是**本次丢弃的字符数**（增量口径，v0.7.0 起；旧日志是累计快照，统计时轻微多计可忽略）。

客户端侧看 `probe.jsonl`：有 `survey` 没有 `expand`，说明折叠头选择器没匹配上（把 survey 内容贴出来即可校准）。v0.7.0 起自动展开引擎的每次动作也会上报：`how:"auto-open"` / `how:"auto-close"`（带 `streaming`、`tries`），用于验证"流式展开/完成收起"是否按预期工作。

---

## 📏实测数据

本机真实运行（DSH 0.2.2-rc.5 + `openai-completions` 兼容 provider `cn:deepseek-v4.1-flash`，`reasoningEffort: max`），2026-11-28：

```text
calls=180  withReasoning=123
ok=107  ok-after-retry=1  gave-up=0  no-reasoning=57  inconclusive=15
retries=1  discardedChars=125
首句中文率 87.0%   最终中文率 87.8%
英文开场 Top: "huge insight" ×1
```

- 有 reasoning 的 123 次里，107 次首句就是中文；13 次判不出（开头是 shell 命令 / 路径），保守放行；
- 只有 **1 次**真的判成英文 → 丢弃 125 字符 → 重采样成功（`ok-after-retry`）；
- 对照无插件基线 28.0% 的首句英文率，本机此时约 2% 左右（样本小，不夸大成结论）。

结论：**闭环成立**——判英文、丢整次、重采样、只发中文，全链路在真实 provider 上跑通，没有一次 `gave-up`（也就没有吞过回答）。

同一台机器累计到 2026-12-03（`events.jsonl` 19398 条事件 / 12 个模型，`node bin/report.mjs` 实跑）：

```text
calls=18792  withReasoning=14345
ok=8976  ok-after-retry=118  gave-up=115  empty-reasoning=3738  no-reasoning=4447
retry=319（其中全文终审 167）  cooldown=232
首句中文率 62.6%   最终中文率 63.4%   重采样成功率 37.0%
丢弃英文思考 4,622,160 字符 ≈ 3.47M token（估算）
```

- **超过一半的拦截来自全文终审**（319 次重采样里 167 次是 `stage:"full"`）——也就是"开头几个中文字、正文全英文"这一形态。v0.8.0 之前这部分 100% 漏网，正是用户反馈"中文思考+后面全部是英文"的来源。按模型看几乎全部集中在 `cn:hy4std`（973 次调用 / 175 次重采样 / 其中 156 次终审）。
- **首句中文率 62.6% 不是变差**：2026-11-28 那次 87.0% 是单模型单路由；现在混跑了 12 个模型，其中 `cn:deepseek-v4.1-flash` 有 34.2% 的调用返回**空思考块**（3738 条 `empty-reasoning`），这些计入分母但不计入首句中文，把比率拉低。
- **`gave-up` 115 次全是 fail-open**：重采样后仍判英文就放行，宁可漏也不吞回答；`error` 事件 0 条。
- 下面是抓取时刻的快照，日志一直在长，实时数看面板「概览」或 `node bin/report.mjs`。
- 面板与 CLI 读的是同一份事件，口径一致；`fullWhy` 诊断记录每次终审拦截的汉字数、汉字占比、纯英文句字符占比与行占比，误杀可就地取证。

---

## ✅已知限制

> 分「做不到的」与「做不好的」，每条给原因。

- **中文首句零额外请求**：只是开头 ~64 个干净字符延迟到判定后才下发（毫秒级）。
- **英文首句多一次请求**：被丢弃那次的 token 不进对话（事件里记 `discarded` 字符数），但确实多花一次钱。熔断就是为此。
- **token 开销账（面板显示的是估算）**：闸门本身每请求固定 ~200 token 提示词（系统分节 + 重采样提示），占不认识中文成本的用户大头；被丢弃的英文思考按 ~0.75 token/字符估算折算（中文 1 字/token、英文 4 字符/token 混合口径），总览页显示"丢弃思考 ≈Nk 字符 ≈N tok（估算）"。原则是**自然省 token**——丢弃英文重采样本身避免了"英文思考 + 中文回答"的双倍输出，没有为省而砍功能。
- **判定即停，不囤积**：开头判定只读前 ~2K 字符（`SAMPLE_KEEP` 上限）；`fullScan` 的全文终审窗口上限是 `scanKeep`（默认 16K，可调 2K–64K），且**只在 reasoning 块内多扣**，正文与工具调用永不扣留——判出中文后整块一次性放行，正文无残缺。
- **中途转英文**：v0.8.0 起默认拦截——`fullScan` 全文终审专杀"开头中文、正文英文"（这是真实使用中最高频的漏网形态）；预算敏感场景可关（`fullScan: false`）退回 v0.7.x 行为。多扣的只是 reasoning 块内的下发延迟，请求数与正文不变。
- **技术性中文思考不误杀（v0.8.2，数据校准）**：终审判据用本机 19360 条真实 reasoning 全文校准——确定英文 3444 条拦下 99.94%，确定中文 3673 条误杀 0（v0.8.0 与 v0.8.1 各误杀 114 条）。核心是**汉字绝对量护栏**：汉字 ≥200 直接放行，任何字符占比都不能翻盘；占比判据则要求字符占比与行占比同时过半，避免一段超长英文引用把整段中文思考拖翻。被丢弃的事件带 `fullWhy` 诊断，误杀可就地取证。
- **`reasoningEffort: off` / 无 reasoning 的路由不介入**：没 thinking 就没得判。
- **不 import 任何 `@deepseek-ai/dsh-*` 包**：这些包由宿主 loader 解析，插件自带 node_modules 反而会崩。
- **零第三方依赖**：全部是 node 内置模块 + 相对导入，不需要 `pnpm install`、不需要 schemastery，装进 profile 就能跑。
- **自动展开依赖 DOM 选择器**：宿主改 UI 结构后需按 `probe.jsonl` 校准（这是唯一"不硬"的地方）。
- **`purpose` 实测是空字符串**（不是 `agent-loop`），所以 `skipPurposes` 目前挡不住主循环，只对显式设 purpose 的调用有效。
- 不做"事后翻译"：那只是把英文思考换个语言给你看，模型还是在用英文想。真要翻译可以装官方 `@deepseek-ai/dsh-experimental-cot-translation-bundle`，两者不冲突。

---

还有四条**已知未解问题**（空思考块归因、重采样成功率偏低、长会话 A/B 未做、engines 上界未复核），见 [docs/EVIDENCE.md 第 7 节](docs/EVIDENCE.md#7-还没解决的诚实清单)。

## ❔FAQ

**Q：会不会把我的回答吞掉？**
不会。三条 fail-open 保底：判不出、预算用完、重采样仍英文（`gave-up`）——全部原样放行。

**Q：子代理（subagent）也生效吗？**
生效。闸门挂在 `llm` 服务的 `llm/stream` waterfall 上，所有走这个接口的调用（主循环、子代理、后台任务）都会经过它。这一点比"往系统提示词里加分节"更彻底。

**Q：为什么不用"翻译思考内容"来解决？**
翻译改的是**显示**，模型还是在用英文想。它能让日志变中文，但改不了"中文提问被翻成英文再推理"的语义损耗。

**Q：会不会和别的语言插件冲突？**
如果同时装了别的"提示词型"语言插件，只会多一段提示词，不会有副作用；但**不要**同时装两个"流层强制"插件，否则会互相丢流、重采样翻倍。

**Q：模型就是不听话怎么办？**
熔断会接管：连续 3 次判死后进入 10 分钟冷却，期间照常出结果。想更硬可以把 `maxAttempts` 提到 3，但注意成本是乘法关系。

**Q：改完代码要重装吗？**
`link:` 安装不用（junction 指向源码，重启即可）；`file:` 拷贝安装要 `remove_bundle` 再装一次。

---

## 🗂️目录结构

```
dsh-zh-thinking/
├── lib/
│   ├── index.js        # 插件主体：提示词小节 + llm/stream 闸门 + 事件日志 + API 挂载 + /zh-thinking 命令
│   ├── judge.js        # 纯函数语言判定（剥代码/路径/URL 后数汉字与英文词）+ 假名（v0.7.3）+ 谚文（v0.7.4）+ 中文密度阈值（v0.8.0）+ fullStats()/fullVerdict() 全文终审（v0.8.2：汉字护栏 + 双占比门槛）+ explain() + retryHint(sample, stage)
│   ├── api.js          # /zh-thinking/api/* 八条路由（stats/events/config/probe/health/judge/export/clear）
│   ├── stats.js        # 事件聚合（中文率、Top 开场词、24h、7日、按模型含空思考率与重采样成功率、recent、配置快照）
│   └── client.js       # 客户端半：自动展开 + 四标签控制台（theme-token 样式，ModuleLoader 形态，无 JSX）
├── bin/
│   └── report.mjs      # 命令行统计
├── test/
│   ├── gate.test.mjs            # 闸门行为 + 判定语义（含熔断）
│   ├── stats.test.mjs           # 聚合与 API
│   ├── config.test.mjs          # 配置优先级与夹紧
│   ├── client.test.mjs          # 客户端入口/渲染/判定回归（钉住真实 DOM 采样）
│   ├── v050.test.mjs            # v0.5.0：explain / 新统计字段 / 4 条新 API / 斜杠命令
│   ├── autexpand-v060.test.mjs  # v0.6.0：自动展开状态机（增量展开/冷却/用户收起/完成收起）
│   ├── v073.test.mjs            # v0.7.3：日文假名判定 / retryHint 样本 / byModel 空思考率
│   ├── v074.test.mjs            # v0.7.4：韩文谚文判定 / keepDroppedSample 开关 / recent 全文透传
│   ├── v080.test.mjs            # v0.8.0：全文终审（块尾拦下+重采样）/ 中文密度防线 / retryHint 分级
│   ├── v081.test.mjs            # v0.8.1：fullRetries 聚合与 byModel 分桶 / 带 stage:full 的 /stats 不再 500
│   ├── v081b.test.mjs           # v0.8.1：句级终审 —— 中文技术思考不误杀 / 中文开头+英文段仍拦 / 代码块跳过
│   ├── v083.test.mjs            # v0.8.2：终审判据定稿 —— 汉字护栏与边界 / 双判据两个方向 / 短样本取舍
│   ├── v084.test.mjs            # v0.8.3：/judge 带 final 终审对象 / 开头与终审可不同
│   └── v084b.test.mjs           # v0.8.4：recent 透传 fullWhy / 诊断数值规整 / CLI 报告端到端
├── docs/
│   ├── EVIDENCE.md     # 判据依据与可复现实验（19360 条真实思考全文校准，含已知未解清单）
│   ├── DETAIL.md       # 插件市场详情页文案
│   ├── xiaohongshu.md  # 小红书风格介绍（长/短两版）
│   ├── PUBLISH.md      # 发布清单：仓库描述、topics、Release notes
│   └── RELEASE.md      # 发布手册：SemVer 约定与发布后复核
├── cordis.patch.yml    # bundle patch（默认配置）
├── package.json
├── CHANGELOG.md
├── LICENSE
└── README.md
```

---

## 🛠️开发

```powershell
npm test          # 201 个测试，纯 node:test，无第三方依赖
npm run check     # 六个入口文件的语法检查
npm run report    # 真实运行统计
```

测试里**没有 mock 掉宿主契约**：闸门用例用假 `ctx`/假 `llm`，但假 `llm.stream` 会**重新经过监听器**，模拟宿主 waterfall 的真实时序——"自己拦自己"的问题就是这样被抓出来的。

---

## 🗺️Roadmap

- [x] 按 provider/model 分组统计（v0.5.0 已实现 `byModel`）
- [x] 事件导出 / 清空 / 判定测试工具（v0.5.0 已实现 `/export` `/clear` `/judge`；v0.8.3 判定测试同时显示开头判定与全文终审，判据可自查）
- [x] 界面主题自适应（v0.5.0 改用 `--dsw-alias-*` token，亮暗通吃）
- [x] 面板里直接看"被丢弃样本"的原文（v0.7.4 已实现 `keepDroppedSample` 隐私开关，默认关，开启后事件"全文展开"）
- [x] `expandMode: smart` 的替代方案——v0.6.0 的 `auto` 已用增量状态机实现"流式展开/完成收起/用户覆盖优先"

---

## 📄License 与致谢

MIT。

- 首句强预测因子的实测数据来自 [dsh-zh-yayan](https://github.com/ArthurZhu1992/dsh-lang-rule)（ArthurZhu1992），本插件的存在理由基本就建立在这组数据上；
- `llm/stream` waterfall 的用法参考了 **billion-context**、**dsh-free-search** 这两个已装插件的真实实现；
- 早期同类插件 [dsh-chinese-thinking](https://github.com/DevilSpiderX/dsh-chinese-thinking) 的"只读检测 + 下一次强化"路线，是本插件做"当前回合丢弃重采样"的直接反例。
