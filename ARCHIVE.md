# 归档说明（Archived）

| 项 | 值 |
|---|---|
| 🔒 归档日期 | **2026-12-13** |
| 📦 最后版本 | **v0.13.3**（代码与 v0.13.2 相同，本版只加归档声明） |
| 🚫 状态 | **停止维护（No longer maintained）· 只读** |
| ⚖️ 许可 | MIT（保持可读、可 fork、可自用） |
| 🧾 归档原因 | 见下「为什么归档」 |

---

## 为什么归档

不是因为它坏了，是因为**它已经没有更多值得投入的地方了**：

1. **功能闭环**。拦截 → 判语言 → 丢弃 → abort → 带样本重采样 → 熔断 → 全文终审，全链路跑通并经过真实流量验证。
2. **判据已到收益边界**。747 块真实中文思考回放，误杀 **0.13%**；真英文召回 6/6 短句 + 1256 字符长段全拦；
   三个真实敏感块在 7 种 chunk 切法下判定一致。再压那 1 条残余误杀（T6S6，han=49）需要改成按句滚动判定，
   成本明显高于收益。
3. **真机 retry 率已归零**。7.28%（v0.8.6）→ 4.48%（v0.9.0）→ 0.31%（v0.10.0）→ 0（v0.11.0 起）。
   闸门几乎不再触发 —— 这本就是设计目标（提示词那一层先把首句拉成中文）。
4. **Hello 生态无人再跟**。自查 106 个同类条目，没有一个做「判语言 → 丢弃 → 重采样」；继续读第 27 家边际收益趋零。

---

## ✅ 已验证（有证据，可复跑）

| 项 | 结论 | 证据 |
|---|---|---|
| 中文思考误杀率 | **0.13%**（747 块 1 条） | `scripts/verify-090.mjs` 回放真实会话 |
| 真英文召回 | 6/6 短句 + 1256 字符长段全拦 | 同上 |
| 分片一致性 | 3 个真实块 × 7 种切法判定一致 | `test/v0100-fragment.test.mjs` |
| 真机 retry 率 | 7.28% → 0.31% → 0 | 按 `apply` 版本分段统计 47,004 行事件 |
| 注入到达 | 段名命中、few-shot 命中，`doctor` 退出码 0 | `node bin/doctor.mjs` |
| 测试 | **201 项 / 0 失败 / 0 todo** | `node --test test/*.test.mjs` |

---

## ⚠️ 未验证（**这条最要紧**）

**强制中文思考对答案准确率的代价，本项目一次都没测过。**

三篇 2025 年独立实证都说存在：

- EMNLP 2025 Findings《When Models Reason in Your Language》[arXiv:2505.22888](https://arxiv.org/abs/2505.22888)：
  > "Prompt based interventions that force models to reason in the user's language **improve readability and
  > oversight but reduce answer accuracy**, exposing an important trade off."
- [arXiv:2505.17407](https://arxiv.org/abs/2505.17407)：被约束同语言推理性能下降，低资源语言更明显；高资源语言 generally preserves。
- [arXiv:2508.14828](https://arxiv.org/abs/2508.14828)：Target-CoT 落后 En-CoT，**数学类长链任务差距更大**。

中文属高资源语言，代价可能小于低资源语言 —— **但没测过就不许说小**。
要测就是：MMMLU 中文子集 / MATH-500 × 允许英文思考 vs 强制中文 × 对比准确率。

其余未验证项：

- `truncateDropped`（落盘截断）的 GUI 渲染未人工验；
- `late-latin` 旁路监视在真实流量里是否出现未确认（不出现说明 DSH 不产出多个 reasoning 块，D4 是伪问题）；
- D3（请求链不重跑）**暂未找到方法**：需宿主 `dsh-llm-retry` 契约，机制在 `app.asar` 内、本机无解包（3 条尝试样本见锚点 A-396）。

---

## 怎么继续用它

```powershell
# 1) fork 或直接 clone（归档后仍可读、可 fork）
git clone https://github.com/xiaobu573040026/dsh-zh-thinking.git

# 2) 装到自己机器（link 安装：改源码即生效）
dsh plugin --profile desktop add file:D:/path/to/dsh-zh-thinking

# 3) 验一句：证明提示词段真的进了请求
node bin/doctor.mjs      # 退出码 0 = 已到达

# 4) 停机三法（任一即可）
#    enabled:false / DSH_ZH_THINKING_OFF=1 / 删掉 <stateDir>/off
```

DSH 版本边界：本包声明 `engines.dsh: >=0.2.2-rc.1 <0.3.0-0`。宿主升到 0.3.x 后 `llm/stream` 契约可能变，**未验证**。

---

## 什么情况下值得重启这个项目

- 宿主升到 `0.3.x` 或 `llm/stream` 契约变更；
- 真实流量里 `retry` 率回升到 >1%；
- `late-latin` 频繁出现（说明同轮多块漏检是真问题，值得付扣留延迟去拦）；
- **有人愿意投入测准确率代价** —— 这是唯一还没量化的核心问题，也是第一优先。

---

## 溯源

- 判据为什么这么定：`docs/EVIDENCE.md`（证据分级 + 19,360 条语料标定 + 反例实验 + 未解决清单）
- 机制与每版变更：`docs/DETAIL.md`、`CHANGELOG.md`（0.1.0 → 0.13.3 全程）
- 交付与维护交接：`DELIVERY.md`
- 生态对照（106 条目 / 44 包逐行表 / 26 家精读）：外置于工作区，未随仓库发布

MIT。
