// v0.8.1 回归：全文终审不得误杀技术性中文思考。
// 真机事故：v0.8.0 用「全文汉字占比 < cjkRatio」判死，中文技术长思考里满屏标识符、
// 路径、命令把这些字符都算进 cleanLength，汉字占比被压到 0.25 以下 → 一万多字符的
// 中文思考被整段丢弃重采样（events.jsonl 里 discarded=11835 / 10471 两条即为实例）。
// v0.8.1 改判据：只有「正文过半字符落在零汉字、≥6 英文词的正文行」才判英文主导。
// v0.8.2 再加两条护栏（真机 19360 条 reasoning 全文验证：真英文 99.4% 拦下、中文误杀 0）：
//   ① 汉字 ≥200 一律放行；
//   ② 除字符占比外还要行占比 ≥0.7 —— 少数超长英文行无法单靠字符占比翻盘。
// 因此下面第 40/92 行的用例形态从「1 中 + 2 英（3 行、行占比 0.67）」改为真实的多行英文形态，
// 而「极短样本夹花」被显式记为已知取舍（宁漏勿杀），见 v083.test.mjs。
import test from "node:test";
import assert from "node:assert/strict";

import { fullVerdict, fullStats, analyze } from "../lib/judge.js";

/** 真实形态：中文技术思考，标识符/路径/命令密度极高，汉字绝对量不少但占比低。 */
const ZH_TECH = [
  "我需要先修 stats.js 的自增。问题是 stats.fullRetries 这个变量根本不存在，导致 /zh-thinking/api/stats 抛 ReferenceError，面板整块变瞎。",
  "修法是在 summarize 里声明 let fullRetries = 0，然后把 models.get(modelKey).fullRetries 累加补上，最后在返回值里输出 fullRetries 字段。",
  "还要检查 client.js:831 那里 stats.fullRetries ?? 0 的用法，确保 Number() 包裹不会把 null 变成 0 以外的值。",
  "release.mjs 里 zip 用的是 path.join(process.env.SystemRoot, 'System32', 'tar.exe')，因为 MSYS 的 GNU tar 处理 -f C:\\... 会报 Cannot connect to C: resolve failed。",
].join("\n\n");

test("fullVerdict: 标识符密集的中文技术思考判 release（v0.8.0 会误杀）", () => {
  const info = analyze(ZH_TECH);
  const hanRatio = info.han / Math.max(1, info.cleanLength);
  assert.ok(hanRatio < 0.25, `样本本身要把汉字占比压到 0.25 以下才有回归意义，实际 ${hanRatio.toFixed(3)}`);
  assert.equal(fullVerdict(ZH_TECH), "release");
});

test("fullVerdict: 中文思考 + 围栏代码块判 release（代码不算任何一种自然语言）", () => {
  const text = [
    "我先跑一下这段代码看看输出：",
    "```js",
    "const s = summarize(events);",
    "console.log(s.fullRetries, s.retries, s.retrySuccessRate, s.emptyReasoning);",
    "const routes = new Map();",
    "server.register({ kind: 'exact', path: PREFIX + '/stats', handler });",
    "```",
    "输出里必须能看到 fullRetries 字段，否则面板的终审计数就是空的。",
  ].join("\n");
  assert.equal(fullVerdict(text), "release");
});

test("fullVerdict: 中文开头 + 大段英文段落仍判 latin（用户报的漏网形态）", () => {
  const text = [
    "好的，我来分析一下这个问题的根源。",
    "",
    "Let me first examine the database schema and understand how the migration system works in this project. The main issue here is that the connection pool is not being released properly when an error occurs during the transaction.",
    "",
    "I should check the transaction middleware to see if it properly handles rollback on failure. Looking at the code, it seems the catch block only logs the error but does not call rollback at all.",
    "",
    "The retry logic also needs a second look because it might swallow errors silently and make the failure invisible in production logs.",
    "",
    "Let me also verify how the pool is created at startup and whether the max connections setting is applied before the first query runs.",
  ].join("\n");
  const r = fullStats(text);
  assert.equal(r.verdict, "latin", `期望 latin，实际 ${r.verdict}（${r.why}）`);
  assert.ok(r.englishLineShare >= 0.7, `英文行占比应 ≥0.7，实际 ${r.englishLineShare}`);
});

test("fullVerdict: 全英文思考判 latin", () => {
  const text =
    "Let me analyze the structure of this repository first. I need to understand how the plugin loading mechanism works before making any changes to the configuration. The key files are index.js and api.js which handle the routing and the state management respectively.";
  assert.equal(fullVerdict(text), "latin");
});

test("fullVerdict: 纯中文长思考判 release", () => {
  const text =
    "我需要先理清这个问题的边界条件。用户报告的是中文思考里出现英文段落，这可能是模型在中途切换了语言，也可能是判定窗口太短导致漏网。我先要确认探测窗口的大小，然后再决定是否要扩展到全文。全文终审的代价是首字延迟增加，但能彻底拦住中途转英文。";
  assert.equal(fullVerdict(text), "release");
});

test("fullVerdict: 过短文本一律 release（不给误判留机会）", () => {
  assert.equal(fullVerdict(""), "release");
  assert.equal(fullVerdict("Let me check."), "release");
  assert.equal(fullVerdict("好的，我看一下。"), "release");
});

test("fullStats: 给出可证伪的诊断（why / 行级占比 / 汉字占比）", () => {
  const bad = fullStats(
    "好的，我来分析。\n\nLet me check the connection pool and the transaction middleware to see whether rollback is called on every failure path in this module. I need to verify the retry logic as well because it might swallow errors silently.",
  );
  assert.equal(bad.verdict, "latin");
  assert.match(bad.why, /英文|汉字/);
  assert.ok(bad.englishShare > 0 || bad.hanRatio < 0.25);
  assert.equal(typeof bad.han, "number");
  assert.equal(typeof bad.lines, "number");

  const good = fullStats(ZH_TECH);
  assert.equal(good.verdict, "release");
  assert.ok(good.han > 50, "中文技术思考的汉字绝对量必须被计入诊断");
  assert.ok(good.englishShare < 0.5);
});

test("fullStats: cjkRatio 只作用于开头密度防线，不影响全文终审判据", () => {
  const text =
    "我先梳理一下思路。\n\n" +
    "Let me check the connection pool and the transaction middleware to see whether rollback is called on every failure path in this module.\n\n" +
    "I need to verify the retry logic as well because it might swallow errors silently and hide the failure.\n\n" +
    "The pool creation at startup also matters, especially whether max connections is applied before the first query runs.";
  // 开头 classify 用 cjkRatio；终审用行级/字符级英文占比 + 汉字护栏，与 cjkRatio 无关。
  const base = fullStats(text);
  const zero = fullStats(text, { cjkRatio: 0 });
  assert.equal(base.verdict, "latin");
  assert.equal(zero.verdict, base.verdict, "cjkRatio 不应改变终审结论");
  assert.equal(zero.englishLineShare, base.englishLineShare);
});

test("fullVerdict: 「一句中文 + 紧跟一长段英文」在同一行内仍判 latin（句级切分）", () => {
  // v0.8.1 首个行级实现只按行看：整行含汉字 → 被算成中文段 → 漏掉后半段英文。
  // 现在按中文句末标点再切一刀，英文片段独立参与统计；但仍有行占比门槛兜底（v0.8.2）。
  const text =
    "我先从头梳理一遍这个需求，把用户提到的每个要点都拆开，逐条对照现有的实现，确认哪些已经覆盖、哪些还有缺口，然后再动手。" +
    "Let me first check the database schema and then examine all the API endpoints carefully before deciding on the implementation approach for this task. The response format needs validation and the error paths need proper handling throughout the whole module.\n" +
    "Let me check the handlers and their error paths next.\n" +
    "The migration runner also needs a dry-run mode so we can inspect the generated SQL before it touches production.\n" +
    "Finally I want to add a regression test that reproduces the pool exhaustion bug end to end.";
  const r = fullStats(text);
  assert.equal(r.verdict, "latin", `期望 latin，实际 ${r.verdict}（${r.why}）`);
  assert.ok(r.englishShare > 0.5, `英文句占比应过半，实际 ${r.englishShare}`);
  assert.ok(r.englishLineShare >= 0.7, `英文行占比应 ≥0.7，实际 ${r.englishLineShare}`);
});

test("fullVerdict: 中文句子里夹英文短语不触发句级判据", () => {
  const text =
    "我需要先确认 llm/stream 这个 waterfall 的调用顺序。然后再看 probe 函数里 pendingFull 的处理逻辑。最后确认 config.js 里 cjkRatio 的默认值是不是 0.25。";
  const r = fullStats(text);
  assert.equal(r.verdict, "release");
  assert.equal(r.englishLines, 0, "夹在中文句子里的标识符不构成英文句");
});
