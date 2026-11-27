# dsh-zh-thinking · 详情

**一句话**：在 `llm/stream` 上拦住思考的英文开头——整段丢弃、带硬指令重采样，只把中文思考送给你。附自动展开与中文思考面板。

---

## 它解决什么

`reasoningEffort: max` 下，DeepSeek 的思考经常整段英文（`Let me…` / `I need…` / `The user…`）。
提示词能让它"答应"用中文，但管不住第一句；社区回放数据表明：**首句英文 → 81.1% 整段英文**，首句中文 → 只有 1.1% 跑偏。

本插件不依赖模型配合：**英文那一次尝试直接作废**，从流的第一段字符就开始判。

## 三个部分

| 部分 | 位置 | 作用 |
| --- | --- | --- |
| 闸门 | host `llm/stream` waterfall | 扣住 reasoning 开头 ≤ `probeChars` 干净字符 → 判 `cjk/latin/pending/exhausted` → `latin` 时 `iter.return()` 丢弃整次流并浅拷贝 options 重发（deep-frozen 不可原地改） → 只透传重采样结果 |
| 自动展开 | client `MutationObserver` | 只点「以 思考/Thinking 起头」的折叠头；命中 DOM 摘要回传 `probe.jsonl` 以便按实测校准 |
| 面板 | client `settings.section` | 拦截数 / 首句中文率 / 最终中文率 / 丢弃字符 / 英文开场 Top 榜 / 24 小时分布 / 三个开关 |

## 安全与成本

- 三条 fail-open：判不出、预算用完、重采样仍英文（`gave-up`）→ 原样放行，绝不吞回答；
- 熔断：连续 `breaker`(3) 次判死进 `cooldownMs`(10min) 冷却，期间不再丢弃重采样；
- 中文首句零额外请求（仅开头判定延迟，毫秒级）；英文首句多一次请求，被丢弃那次 token 不进对话；
- 只看开头，中途转英文不拦（刻意取舍）；
- 不 import 任何 `@deepseek-ai/dsh-*`，全部依赖走宿主 loader。

## 实测（DSH 0.2.2-rc.5，`cn:deepseek-v4.1-flash`，max）

```
calls 180 / withReasoning 123 / ok 107 / ok-after-retry 1 / gave-up 0
首句中文率 87.0%  最终中文率 87.8%  丢弃 125 字符
```

## 配置

`enabled` `prompt` `gate` `probeChars(64)` `minHan(3)` `maxAttempts(2)` `skipPurposes` `log` `stateDir` `autoExpand` `expandMode(all|live)` `breaker(3)` `cooldownMs(600000)`

面板保存值写 `<stateDir>/config.json`，优先级高于 `cordis.patch.yml`；除装配级开关外**下一次调用即生效**。

## 命令与接口

```powershell
dsh plugin --profile desktop add github:xiaobu573040026/dsh-zh-thinking
node bin/report.mjs --last 10
npm test        # 39 个测试
```

`GET /zh-thinking/api/stats` · `GET /zh-thinking/api/events?limit=N` · `GET|POST /zh-thinking/api/config` · `POST /zh-thinking/api/probe`

## 适用

DSH ≥ 0.2.2-rc.1，web 平台。需要 reasoning 的模型/路由；`reasoningEffort: off` 不介入。
