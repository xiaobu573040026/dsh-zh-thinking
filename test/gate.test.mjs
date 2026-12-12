import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { classify, analyze, stripNoise, hasHan, RETRY_HINT } from "../lib/judge.js";
import { apply, PROMPT_SECTION } from "../lib/index.js";

const ZH = "我需要先确认宿主是否允许在 waterfall 里重新发起请求，然后判断重试的成本。";
const EN = "Let me check whether the host allows re-dispatching inside the waterfall, then weigh the retry cost.";

test("classify: 中文思考立刻判为 cjk", () => {
  assert.equal(classify(ZH), "cjk");
  assert.equal(classify("好"), "pending");
  assert.equal(classify("思考"), "pending");
  assert.equal(classify("我先"), "pending"); // 2 个汉字，未达 minHan
  assert.equal(classify("我先看"), "cjk");
});

test("classify: 英文思考判为 latin", () => {
  assert.equal(classify(EN), "latin");
  assert.equal(classify("We need to check the llm stream listener before we retry anything."), "latin");
  assert.equal(classify("The user wants forced Chinese thinking, so we must sample the first tokens."), "latin");
});

test("classify: 短前缀不会误判（pending 而不是 latin）", () => {
  assert.equal(classify(""), "pending");
  assert.equal(classify("Let"), "pending");
  assert.equal(classify("Let me"), "pending");
  assert.equal(classify("`ctx.llm.stream()`"), "pending");
});

test("classify: 代码与路径不参与语言判定", () => {
  const sample = "```ts\nconst x = ctx.llm.stream(options)\n```\n`C:\\Users\\me\\app.asar` https://example.com/a/b";
  const info = analyze(sample);
  assert.equal(info.han, 0);
  assert.equal(info.words, 0, "代码、路径、URL 应被剥掉");
  assert.equal(classify(sample), "pending");
});

test("classify: 中英混排（中文叙述 + 英文标识符）仍是 cjk", () => {
  const sample = "我要在 llm/stream 上用 AsyncLocalStorage 做重入保护，并把 GenerateOptions 浅拷贝一份。";
  assert.equal(classify(sample), "cjk");
});

test("classify: 窗口耗尽且无任何语言信号 → exhausted（fail-open）", () => {
  const sample = "→ ← ↑ ↓ ①②③".repeat(20);
  assert.equal(classify(sample, { probeChars: 16 }), "exhausted");
});

test("stripNoise / hasHan 基本契约", () => {
  assert.equal(stripNoise("`let me` go"), "go");
  assert.equal(hasHan(ZH), true);
  assert.equal(hasHan(EN), false);
  assert.match(RETRY_HINT, /简体中文/);
  assert.match(PROMPT_SECTION, /思考语言/);
});

// ---------------------------------------------------------------------------
// 闸门集成测试：假 ctx + 假 llm 跑真实的 apply()/listener 代码路径。
//
// install([第一段, 重采样1, 重采样2…]) —— 第 1 段由调用方通过 next() 交付，
// 第 k 次重采样由假 llm.stream 交付；假 llm.stream 会**重新经过监听器**，
// 用来验证 SKIP 标记 / ALS 的重入保护在真实 waterfall 里成立。
// ---------------------------------------------------------------------------

function makeChunkFactory() {
  let index = 0;
  return function block(text, { withTool = false } = {}) {
    const i = index;
    const chunks = [
      { type: "block-start", index: i, blockType: "reasoning" },
      ...split(text).map((t) => ({ type: "reasoning-delta", index: i, text: t })),
      { type: "block-end", index: i, block: { type: "reasoning", text } },
      { type: "block-start", index: i + 1, blockType: "text" },
      { type: "text-delta", index: i + 1, text: "回答。" },
      { type: "block-end", index: i + 1, block: { type: "text", text: "回答。" } },
    ];
    if (withTool) {
      // 真实流里工具调用排在 reasoning / text 之后，夹具必须与宿主一致
      chunks.push(
        { type: "block-start", index: i + 2, blockType: "tool-call" },
        { type: "tool-call-delta", index: i + 2, id: "t1", name: "now", argumentsDelta: "{}" },
        { type: "block-end", index: i + 2, block: { type: "tool-call", id: "t1", name: "now", arguments: "{}" } },
      );
    }
    chunks.push(
      { type: "usage", usage: { inputTokens: 1, outputTokens: 1 } },
      { type: "finish", reason: withTool ? "tool-calls" : "stop" },
    );
    index += 2;
    return chunks;
  };
}

function split(text) {
  const out = [];
  for (let i = 0; i < text.length; i += 7) out.push(text.slice(i, i + 7));
  return out;
}

function scriptOf(chunks) {
  return async function* () {
    for (const chunk of chunks) yield chunk;
  };
}

function makeCtx() {
  const listeners = new Map();
  const services = {};
  const base = {
    logger: { info() {}, warn() {}, debug() {} },
    on(event, fn) {
      listeners.set(event, fn);
      return () => listeners.delete(event);
    },
    inject(deps, callback) {
      const sub = { ...base };
      for (const dep of deps) if (services[dep]) sub[dep] = services[dep];
      callback(sub);
    },
    listeners,
    services,
  };
  return base;
}

async function collect(iterable) {
  const out = [];
  for await (const chunk of iterable) out.push(chunk);
  return out;
}

function tempState() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "zh-thinking-"));
}

function events(dir) {
  const file = path.join(dir, "events.jsonl");
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

const options = Object.freeze({
  provider: "workbuddy",
  model: "cn:deepseek-v4.1-flash",
  reasoningEffort: "max",
  messages: Object.freeze([{ role: "user", content: "hi" }]),
  system: "BASE",
  purpose: "agent-loop",
});

function install(attempts, config = {}) {
  const stateDir = config.stateDir ?? tempState();
  const ctx = makeCtx();
  const calls = [];
  const llm = {
    stream(opts) {
      calls.push(opts);
      const script = attempts[Math.min(calls.length, attempts.length - 1)];
      const stream = () => scriptOf(script)();
      // 模拟宿主：waterfall 会把每一次调用都重新过一遍监听器
      const listener = ctx.listeners.get("llm/stream");
      return listener ? listener(opts, stream) : stream();
    },
  };
  ctx.services.llm = llm;
  ctx.services.systemPrompt = {
    sections: [],
    // v0.10.0：宿主中央 order 查询（dsh-zh-yayan/index.js:406 用同一个方法探测上界）。
    // 默认按 dsh 0.2.2-rc.3 实测值 10200 回答；传 hostSectionMax 可模拟宿主上调上界，
    // 传 hostSectionOrderThrows 可模拟方法抛错（插件必须回退而不是崩）。
    getSectionOrder(name) {
      if (config.hostSectionOrderThrows) throw new Error("boom");
      if (name !== "DEPLOYMENT_PERSONA_SUFFIX") return undefined;
      return config.hostSectionMax;
    },
    section(entry) {
      this.sections.push(entry);
      return () => {};
    },
  };
  apply(ctx, { stateDir, ...config });
  const listener = ctx.listeners.get("llm/stream");
  const run = (opts = options) => {
    const first = () => scriptOf(attempts[0])();
    return collect(listener ? listener(opts, first) : first());
  };
  return { ctx, calls, stateDir, listener, run };
}

test("闸门：第一次就是中文 → 原样透传，一次上游调用都不用补", async () => {
  const first = makeChunkFactory()(ZH);
  const { calls, stateDir, run } = install([first]);
  const out = await run();
  assert.deepEqual(out, first, "放行时下游必须看到逐 chunk 相同的流");
  assert.equal(calls.length, 0, "中文首句不应该触发重采样");
  const kinds = events(stateDir).map((e) => e.kind);
  assert.ok(kinds.includes("apply"));
  assert.ok(kinds.includes("ok"));
});

test("闸门：英文 → 整段丢弃并重采样，下游只看到中文那一次", async () => {
  const english = makeChunkFactory()(EN);
  const chinese = makeChunkFactory()(ZH, { withTool: true });
  const { calls, stateDir, run } = install([english, chinese]);
  const out = await run();
  assert.equal(calls.length, 1, "应当恰好重采样一次");
  assert.deepEqual(out, chinese, "下游只能看到重采样后的流，英文那一次的 chunk 一个都不能漏出去");

  const retry = calls[0];
  assert.notEqual(retry, options, "重采样必须用新的 options 对象（loop 请求是 deep-frozen 的）");
  assert.ok(retry.system.startsWith("BASE"), "必须保留原 system");
  // v0.9.0：v0.8.0 起强化指令由 retryHint(sample, stage) 动态生成（带被判样本开头 40 字符），
  // judge.js 里那个静态 RETRY_HINT 常量已不再进入请求 —— 旧断言 includes(静态常量) 因此恒假，
  // 这就是本测试在 v0.8.6 原版上就红的原因（不是功能坏了，是断言盯错了对象）。
  assert.ok(retry.system.includes("已被整段丢弃并重新采样"), "必须带上强化指令（动态文案）");
  assert.ok(retry.system.includes("必须从头到尾都用简体中文书写"), "强化指令要点到语言要求");
  assert.equal(retry.purpose, "agent-loop");
  assert.equal(Object.isFrozen(retry), false);

  const kinds = events(stateDir).map((e) => e.kind);
  assert.ok(kinds.includes("retry"), "应记录一次 retry");
  assert.ok(kinds.includes("ok-after-retry"));
});

test("闸门：两次都英文 → fail-open，仍然给出回答但记为 gave-up", async () => {
  const a = makeChunkFactory()(EN);
  const b = makeChunkFactory()(EN);
  const { calls, stateDir, run } = install([a, b]);
  const out = await run();
  assert.equal(calls.length, 1, "maxAttempts=2 时最多再采样一次");
  assert.deepEqual(out, b, "用尽预算后必须放行，不能把回答吞掉");
  assert.ok(events(stateDir).some((e) => e.kind === "gave-up"));
});

test("闸门：模型没有 reasoning（只有正文）→ 不重采样", async () => {
  const plain = [
    { type: "block-start", index: 0, blockType: "text" },
    { type: "text-delta", index: 0, text: "Hello there, this is a normal answer with no reasoning at all." },
    { type: "block-end", index: 0, block: { type: "text", text: "..." } },
    { type: "finish", reason: "stop" },
  ];
  const { calls, stateDir, run } = install([plain]);
  const out = await run();
  assert.deepEqual(out, plain);
  assert.equal(calls.length, 0);
  assert.ok(events(stateDir).some((e) => e.kind === "no-reasoning"));
});

test("闸门：英文思考 + 带工具调用 → 整次丢弃，工具调用也不泄漏", async () => {
  const english = makeChunkFactory()(EN, { withTool: true });
  const chinese = makeChunkFactory()(ZH, { withTool: true });
  const { run } = install([english, chinese]);
  const out = await run();
  assert.deepEqual(out, chinese);
  assert.ok(out.some((c) => c.type === "tool-call-delta"), "重采样后的工具调用必须保留");
});

test("闸门：重采样的流不会被第二次判定（重入保护）", async () => {
  const english = makeChunkFactory()(EN);
  const chinese = makeChunkFactory()(ZH);
  const { calls, run } = install([english, chinese]);
  const out = await run();
  assert.equal(calls.length, 1, "重采样请求内部不能再触发一次重采样");
  assert.deepEqual(out, chinese);
});

test("闸门：reasoningEffort=off 时完全不介入", async () => {
  const plain = [{ type: "reasoning-delta", index: 0, text: EN }];
  const { calls, run } = install([plain]);
  const out = await run({ ...options, reasoningEffort: "off" });
  assert.deepEqual(out, plain);
  assert.equal(calls.length, 0);
});

test("闸门：skipPurposes 命中时不介入", async () => {
  const plain = [{ type: "reasoning-delta", index: 0, text: EN }];
  const { calls, run } = install([plain], { skipPurposes: ["session-title"] });
  const out = await run({ ...options, purpose: "session-title" });
  assert.deepEqual(out, plain);
  assert.equal(calls.length, 0);
});

test("闸门：maxAttempts=1 等价于不重采样", async () => {
  const english = makeChunkFactory()(EN);
  const { calls, stateDir, run } = install([english], { maxAttempts: 1 });
  const out = await run();
  assert.equal(calls.length, 0);
  assert.deepEqual(out, english);
  assert.ok(events(stateDir).some((e) => e.kind === "gave-up"));
});

test("闸门：gate=false 时不重采样（监听器仍在，面板可热打开）", async () => {
  const english = makeChunkFactory()(EN);
  const { ctx, calls, stateDir, run } = install([english], { gate: false });
  // 监听器照样挂上：面板把 gate 打开后立即生效，不需要重启宿主。
  assert.equal(ctx.listeners.has("llm/stream"), true, "监听器应在，靠 cfg.gate 放行");
  assert.equal(ctx.services.systemPrompt.sections.length, 1);
  // v0.10.0：order 改为运行时探测。断言的是「排在宿主全部 section 之后」这一性质，
  // 不是某个魔数 —— 旧断言钉死 10250 正是宿主上调上界后会静默错位的那个值。
  assert.ok(ctx.services.systemPrompt.sections[0].order >= 11200, "order 必须高于宿主上界 10200 至少 1000");
  const out = await run();
  assert.deepEqual(out, english);
  assert.equal(calls.length, 0);
  // 关着闸门就不该产生任何 per-call 事件（只有 apply）。
  const kinds = events(stateDir).map((e) => e.kind);
  assert.deepEqual(kinds, ["apply"]);
});

test("熔断：连续 gave-up 到阈值后进冷却，冷却期内直接放行", async () => {
  const english = makeChunkFactory()(EN);
  // maxAttempts=1 ⇒ 每次调用最多判一次，判死就 gave-up，不重采样。
  const { calls, stateDir, run } = install([english], { maxAttempts: 1, breaker: 2, cooldownMs: 60_000 });

  assert.deepEqual(await run(), english);
  assert.deepEqual(await run(), english);
  const before = calls.length;
  // 第三次：已在冷却里，原样透传，不再打上游。
  assert.deepEqual(await run(), english);

  const kinds = events(stateDir).map((e) => e.kind);
  assert.equal(kinds.filter((k) => k === "gave-up").length, 2);
  assert.equal(kinds.filter((k) => k === "cooldown").length, 1);
  assert.equal(calls.length, before, "冷却期内不该重采样");
});


test("闸门 v0.7：retry/gave-up 的 discarded 必须等于完整英文思考长度（dropped 回归）", async () => {
  const a = makeChunkFactory()(EN);
  const b = makeChunkFactory()(EN);
  const { calls, stateDir, run } = install([a, b]);
  await run();
  assert.equal(calls.length, 1);
  const retry = events(stateDir).find((e) => e.kind === "retry");
  const gaveUp = events(stateDir).find((e) => e.kind === "gave-up");
  assert.ok(retry, "应有 retry 事件");
  assert.ok(retry.discarded >= 24, "至少收到判出 latin 所需的 latinLetters 门槛字符，不能是 0");
  assert.ok(gaveUp, "应有 gave-up 事件");
  assert.equal(gaveUp.discarded, retry.discarded, "gave-up 分支必须同样累计丢弃量（两次输入相同，停止点相同）");
});

test("闸门 v0.7：长代码块开头的思考不会被误判为英文（fail-open 放行）", async () => {
  // 围栏代码块是噪声：stripNoise 应当把它剥掉，剥完无语言信号 → exhausted/pending → 放行。
  const code = "let me start\n```python\n" + "import os  # load model and parse config\n".repeat(120) + "\n```";
  const first = makeChunkFactory()(code);
  const { calls, stateDir, run } = install([first], { probeChars: 64 });
  await run();
  assert.equal(calls.length, 0, "代码块开头的思考不能触发重采样");
  const kinds = events(stateDir).map((e) => e.kind);
  assert.ok(kinds.includes("ok") || kinds.includes("inconclusive"), "放行要有结局记录");
});

test("RETRY_HINT v0.7：带正面示范（不只禁令）", () => {
  assert.ok(RETRY_HINT.includes("我需要先"), "必须给中文起句的正面示例");
  assert.ok(RETRY_HINT.includes("简体中文"), "必须点名目标语言（config.test.mjs 依赖）");
  assert.ok(RETRY_HINT.length <= 200, "精炼提示词，避免膨胀 token：实际 " + RETRY_HINT.length);
});
