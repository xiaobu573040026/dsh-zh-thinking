# 交付说明（dsh-zh-thinking v0.13.0）

> 交付日：2026-12-13 ｜ 版本 v0.13.0 ｜ 本文是这一轮迭代的收口，也是「暂时停止迭代」的交接凭据。
> 便于离开后仍能判断：现在处于什么状态、凭什么这么说、下次从哪里接。

---

## 1. 一句话

在 DSH 的 `llm/stream` 上拦住英文思考：**首句英文就整段丢弃、带被判样本重采样**，不靠提示词劝说。
判据用 13.9 天 / 47,004 行真实事件 + 747 块真实 reasoning 回放校准，中文误杀 **0.13%**；
真机 retry 率从 **7.28%（v0.8.6）降到 0.31%（v0.10.0）再到 0（v0.11.0 起 19/19 次）**。

---

## 2. 交付了什么（可核对）

| 能力 | 位置 | 证据 |
|---|---|---|
| 强制链路（扣留→判语言→丢弃→abort→重采样→熔断） | `lib/index.js` | 集成测试 + 真机 events |
| 四级判据（开头 / 汉字护栏 / 全文终审 / 句段） | `lib/judge.js` | 747 块回放：误杀 0.13%、真英文全拦 |
| 观察模式 `dryRun` | `lib/index.js` | 事件 `kind:"dry-run"` + `wouldDiscard` |
| 机器可读原因码 `whyCode` / `headCode` | `lib/judge.js` | `/stats` 的 `byWhyCode` |
| 落盘截断 `truncateDropped` | `lib/index.js` | 事件 `kind:"truncated"`；测试 6 条 |
| D4 旁路监视 `late-latin` | `lib/index.js` `drainWatching` | 测试 3 条 |
| 注入到达自检 `bin/doctor.mjs` | `bin/doctor.mjs` | 真机：段名 80 次 / few-shot 87 次 → 已到达 |
| 三重逃生开关 | `loadConfig` | 测试 3 条（env / file / config） |
| 真 A/B `abProbeChars` | `lib/index.js` | 事件 `arm` / `armProbeChars`；测试 2 条 |

**测试：201 项，0 失败，0 todo。** `npm test` 或 `node --test test/*.test.mjs`。

---

## 3. 关键数字（全部可复现）

| 指标 | 值 | 怎么得到 |
|---|---|---|
| 中文思考误杀率 | **0.13%**（747 块 1 条） | `scripts/verify-090.mjs` 回放 `sess-4d52.jsonl` |
| 真英文召回 | 6/6 短句 + 1256 字符长段全拦 | 同上 |
| 分片一致性 | 三个真实敏感块 × 7 种分片全部同判 | `work/tmp/frag-real.mjs` |
| 真机 retry 率 | 7.28% → 4.48% → 0.31% → 0 | `work/tmp/version-stats.mjs` |
| 注入到达 | 段名 80 次 / few-shot 87 次 | `node bin/doctor.mjs` |

---

## 4. 已知问题（按优先级，都带证据）

### 4.1 准确率代价：**从未测量**（最高优先级）

三篇独立实证都说「强制用用户语言推理」提升可读性但**降低答案准确性**，且数学类长链任务差距更大：
arXiv:2505.22888（EMNLP 2025 Findings）、arXiv:2505.17407、arXiv:2508.14828（**本条曾被我们误引，已更正**）。

我们只测了判据精度，**没测过答案是否变差**。测法：MMMLU 中文子集 / MATH-500 × 允许英文思考 vs 强制中文 × 对比准确率。
注：中文是高资源语言，2505.17407 说高资源语言「generally preserves」，所以代价可能小 —— 但没测过就不许说小。

### 4.2 D3 请求链不重跑：**暂未找到方法**

`openRetry` 重调 `llm.stream` ⇒ 整条 waterfall 重跑（外部实测：8 次请求让其他插件各跑 15 次）。
正解是「让 step 失败交给宿主 `dsh-llm-retry`」，但该机制在 `app.asar` 内、本机无解包。
**三条尝试样本**（A-396）：`app.asar` 路径不存在 / `work` 下无 llm 源码 / 三个候选解包目录全空。
影响面：retry 率已 0.31%→0，重跑极少发生，优先级可降。

### 4.3 两项只能真机 GUI 验

- `truncateDropped: true` 时，`[已省略 N 字符英文思考]` 块渲染是否正常；
- `late-latin` 事件是否真的出现（不出现 ⇒ DSH 不产出多个 reasoning 块 ⇒ D4 是伪问题，可删那段代码）。

### 4.4 残余 1 条误杀

T6S6（han=49）：英文段够长时仍会被句段判据判死。再压需要按行/按句滚动判定，成本高于收益。

---

## 5. 验证清单（照抄即可）

```powershell
cd C:\Users\SGY666\Desktop\Note11Tpro\work\dsh-zh-thinking
npm run check                 # 7 个文件 node --check
node --test test/*.test.mjs   # 201 / pass 201 / fail 0 / todo 0
node bin/doctor.mjs           # 退出码 0 = 段已到达且是新文本
node bin/report.mjs --last 10 # 运行统计
```

---

## 6. 维护交接

**改判据前必须先做的三件事**
1. 跑 `verify-090.mjs` 回放 747 块，确认误杀率不升；
2. 跑 `test/v0100-fragment.test.mjs`，确认分片仍一致（v0.11.0 修好的，别退回去）；
3. 用 `dryRun: true` 观察真实流量，再决定是否真拦。

**容易踩的坑**
- `lib/*.js` 是 ESM，改了**必须重启 DSH**；文档与 `bin/` 改了不用重启。
- `cordis.patch.yml` **不要写默认值** —— 优先级高于 `DEFAULTS`，写了就等于悄悄改默认（v0.9.0 曾因此让 `probeChars=256` 整整失效一个版本）。
- 截断类的改动必须做进 `drain()`，只改 `probe()` 的 buffered 会被 drain 原样吐回来（v0.12.0 实测）。
- 本机 github.com:443 时常 TLS 不通，`git push` 会挂 300s；改用 Git Data API 五步（A-398）。

**两份目录的真实差异（终审实测 2026-12-13）**

| 项 | `work/dsh-zh-thinking/`（运行副本） | `work/release/dsh-zh-thinking/`（真 git 仓库） |
|---|---|---|
| 角色 | DSH 实际加载的就是它（`link:` 安装） | `origin` 指向 GitHub，发布从这里走 |
| 产品代码 | 与发布副本 **9 个文件全部 SHA256 相同** | 同左 |
| 测试 | 12 个文件 | **18 个**（多出 v073/v081/v081b/v083/v084/v084b 六个历史测试） |
| docs / scripts | 无 | 有（EVIDENCE/DETAIL/PUBLISH/RELEASE/xiaohongshu + release.mjs/sync-docs.mjs） |
| `.state/` | 有（运行时事件日志，20 MB+） | 无（被 .gitignore 排除） |

⇒ **改代码改源副本**（改完重启 DSH 生效），**发布前把改动的文件复制到发布副本**并跑那里的全量测试（测试更全）。
**不要整目录覆盖** —— 会删掉发布副本独有的 6 个测试与 docs/scripts。
**目录职责**
- `work/dsh-zh-thinking/`：运行时副本（DSH 实际加载的就是它，`link:` 安装）；
- `work/release/dsh-zh-thinking/`：**真 git 仓库**（`origin` = GitHub）；两份内容需手工同步，别整目录覆盖（release 独有 6 个历史测试与 docs/scripts）。

---

## 7. 停止迭代的边界

本版状态：**功能闭环、判据经语料标定、注入到达已实证、八个版本发布链路跑通**。
暂停迭代不阻断使用的理由：默认行为保守（`truncateDropped` 关、`watchLateBlocks` 只记账、判不出就放行），
且任何判据改动都有离线标定 + 分片测试两道闸。

**以下任一情况出现，应当重启迭代**：
- 宿主升到 `0.3.x` 或 `llm/stream` 契约变更（本包声明 `>=0.2.2-rc.1 <0.3.0-0`）；
- 真实流量里 `retry` 率回升到 >1%，或 `late-latin` 频繁出现；
- 有人愿意投入测「准确率代价」—— 那是唯一还没量化的核心问题。

---

## 8. 参考

- 判据为什么这么定：`docs/EVIDENCE.md`（证据分级 + 19,360 条语料标定 + 反例实验 + 未解决清单）
- 机制与参数：`docs/DETAIL.md`（含 v0.9~v0.13 每版变在哪）
- 生态对照（106 条目 / 44 包逐行表 / 26 家精读）：`work/dsh-plugin-survey/COMPARE.md` 与 `STATUS.md`
- 发布流程：`docs/RELEASE.md` + `scripts/release.mjs`

---

MIT。