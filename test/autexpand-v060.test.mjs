// v0.6.0 自动展开机制测试。验证：
//  ① 注入清单仍是 ["slots"]（v0.5.1 回归）
//  ② expandMode 默认 auto（流式展开、完成收起）
//  ③ 增量处理：新出现的思考块被立即请求展开（不等 120ms 全页扫描）
//  ④ 防抖动：同一节点 260ms 内不重复 click
//  ⑤ 用户覆盖优先：用户手动收起后不再自动展开
//  ⑥ 完成收起：文本稳定超 ACTIVE_WINDOW_MS 后自动收起
//  ⑦ 投放上限与前缀判定不变
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const SOURCE = fs.readFileSync(new URL("../lib/client.js", import.meta.url), "utf8");

function makeReact() {
  return {
    createElement(type, props, ...children) { return { type, props: props ?? {}, children }; },
    useState(initial) { return [typeof initial === "function" ? initial() : initial, () => {}]; },
    useEffect(effect) { const c = effect(); if (typeof c === "function") c(); },
  };
}

/** 构造一个最小 DOM 桩：折叠头 div[aria-expanded]。 */
function fakeHead(text) {
  const attrs = { "aria-expanded": "false" };
  const head = {
    nodeType: 1,
    tagName: "DIV",
    className: "_row_l4nv8_26 VJlF5q_row",
    textContent: text,
    parentElement: null,
    getAttribute(name) { return attrs[name] ?? null; },
    setAttribute(name, value) { attrs[name] = value; },
    querySelector() { return null; },
    clicks: 0,
    click() { head.clicks++; attrs["aria-expanded"] = attrs["aria-expanded"] === "true" ? "false" : "true"; },
  };
  return head;
}

function load({ config, heads = [], rafMode = "manual", now = 0 } = {}) {
  const registry = {};
  const fetched = [];
  const listeners = {};
  let observer = null;
  let rafQueue = [];
  let clock = now;
  const sandbox = {
    console: { warn() {}, error() {}, log() {} },
    Date: { now: () => clock },
    // 立即执行 0 延时的回调（requestOpen/requestClose 用它清 programmatic 并置 openedByUs）。
    setTimeout: (fn) => { if (typeof fn === "function") fn(); return 0; },
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    requestAnimationFrame: (fn) => { if (rafMode === "manual") { rafQueue.push(fn); return rafQueue.length; } return 0; },
    fetch(url) {
      fetched.push(url);
      return Promise.resolve({
        ok: true, status: 200,
        json: () => Promise.resolve({ ok: true, config: config ?? { autoExpand: true, expandMode: "auto" }, stats: {} }),
      });
    },
    MutationObserver: class {
      constructor(cb) { observer = this; this.cb = cb; }
      observe() {}
      disconnect() {}
    },
    document: {
      readyState: "complete",
      addEventListener(name, fn) { listeners[name] = fn; },
      querySelectorAll() { return heads; },
      querySelector(sel) { return sel === "main" && heads.length ? { querySelectorAll: () => heads } : null; },
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.__ModuleLoader__ = { load(entry) { registry[entry.id] = entry.factory; } };
  vm.runInNewContext(SOURCE, sandbox, { filename: "client.js" });
  const exportsObj = registry["dsh-zh-thinking"]((name) => {
    if (name === "react") return makeReact();
    if (name === "styles") return { insert() { return () => {}; } };
    throw new Error(`unexpected require("${name}")`);
  });
  return {
    exportsObj, fetched, listeners,
    getObserver: () => observer,
    flushRaf: () => { const q = rafQueue; rafQueue = []; q.forEach((fn) => fn()); },
    tick: (ms) => { clock += ms; },
  };
}

function fakeCtx() {
  return {
    inject(_s, fn) { fn(); },
    slots: { inject(_n, fn) { fn(); }, register() { return () => {}; } },
    effect(fn) { return fn(); },
  };
}

test("v060: 注入清单仍是 slots（v0.5.1 回归）", () => {
  const { exportsObj } = load();
  assert.deepEqual([...exportsObj.inject], ["slots"]);
});

test("v060: 默认 expandMode=auto（流式展开、完成收起，不再 all）", () => {
  assert.ok(SOURCE.includes('return "auto"; // 默认：流式展开，完成收起'));
  assert.ok(SOURCE.includes("ACTIVE_WINDOW_MS = 1800"));
  assert.ok(SOURCE.includes("requestAnimationFrame"));
  assert.ok(!/setTimeout\(run,\s*120\)/.test(SOURCE), "旧的 120ms 全页扫描应移除");
});

test("v060: 新思考块出现 → 增量 rAF 后立即 click 展开（流式实时）", async () => {
  const head = fakeHead("思考正在分析几何结构");
  const harness = load({ heads: [] });
  harness.exportsObj.apply(fakeCtx());
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); // v0.7.2: 冲净 /config microtask 链（configLoaded 门）
  const observer = harness.getObserver();
  assert.ok(observer, "应创建增量 MutationObserver");
  observer.cb([{ type: "childList", addedNodes: [head], target: head }]);
  harness.flushRaf();
  assert.ok(head.clicks >= 1, "新思考块应立即被请求展开，不等 120ms");
  assert.equal(head.getAttribute("aria-expanded"), "true");
});

test("v060: 防抖动 —— 260ms 内重复 mutation 不重复 click", async () => {
  const head = fakeHead("思考稳定输出");
  const harness = load({ heads: [] });
  harness.exportsObj.apply(fakeCtx());
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  const observer = harness.getObserver();
  observer.cb([{ type: "childList", addedNodes: [head], target: head }]);
  harness.flushRaf();
  const after1 = head.clicks;
  observer.cb([{ type: "childList", addedNodes: [head], target: head }]);
  harness.flushRaf();
  assert.equal(head.clicks, after1, "冷却期内不应再次 click（图标不跳）");
});

test("v060: 用户手动收起后不再自动展开（用户覆盖优先）", async () => {
  const head = fakeHead("思考用户接管");
  const harness = load({ heads: [] });
  harness.exportsObj.apply(fakeCtx());
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  const observer = harness.getObserver();
  observer.cb([{ type: "childList", addedNodes: [head], target: head }]);
  harness.flushRaf();
  assert.equal(head.getAttribute("aria-expanded"), "true");
  // 用户收起：事件监听器 + DOM 真实 toggle
  harness.listeners.click({ target: head });
  head.setAttribute("aria-expanded", "false");
  harness.tick(2000); // 超过 ACTIVE_WINDOW_MS
  observer.cb([{ type: "characterData", target: head }]);
  harness.flushRaf();
  assert.equal(head.getAttribute("aria-expanded"), "false", "用户收起后应保持收起");
});

test("v060: 完成后延迟自动收起（不干扰已完成轮次浏览）", async () => {
  const head = fakeHead("思考完成的一轮");
  const harness = load({ heads: [] });
  harness.exportsObj.apply(fakeCtx());
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  const observer = harness.getObserver();
  observer.cb([{ type: "childList", addedNodes: [head], target: head }]);
  harness.flushRaf();
  assert.equal(head.getAttribute("aria-expanded"), "true");
  // 文本稳定超过 ACTIVE_WINDOW_MS：第一次 mutation 记 settleAt
  harness.tick(1801);
  observer.cb([{ type: "characterData", target: head }]);
  harness.flushRaf();
  // 再跨过 SETTLE_GRACE_MS：第二次 mutation 触发收起
  harness.tick(340);
  observer.cb([{ type: "characterData", target: head }]);
  harness.flushRaf();
  assert.equal(head.getAttribute("aria-expanded"), "false", "完成后应自动收起");
});

test("v060: all 模式保持历史展开（向后兼容）", async () => {
  const head = fakeHead("思考历史轮次");
  const harness = load({ heads: [], config: { autoExpand: true, expandMode: "all" } });
  harness.exportsObj.apply(fakeCtx());
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  const observer = harness.getObserver();
  observer.cb([{ type: "childList", addedNodes: [head], target: head }]);
  harness.flushRaf();
  harness.tick(1801 + 321);
  observer.cb([{ type: "characterData", target: head }]);
  harness.flushRaf();
  assert.equal(head.getAttribute("aria-expanded"), "true", "all 模式应选择保持展开");
});

test("v060: autoExpand=false 一票否决（引擎完全不动）", async () => {
  const head = fakeHead("思考正在分析几何结构");
  const harness = load({ heads: [], config: { autoExpand: false, expandMode: "auto" } });
  harness.exportsObj.apply(fakeCtx());
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  const observer = harness.getObserver();
  observer.cb([{ type: "childList", addedNodes: [head], target: head }]);
  harness.flushRaf();
  assert.equal(head.clicks, 0, "autoExpand=false 不得 click");
  assert.equal(head.getAttribute("aria-expanded"), "false");
});

test("v060: /config 未返回前引擎不动（窗口期门）", async () => {
  const head = fakeHead("思考正在分析几何结构");
  const harness = load({ heads: [] });
  harness.exportsObj.apply(fakeCtx());
  // 故意不 await /config promise：此时 configLoaded=false
  const observer = harness.getObserver();
  observer.cb([{ type: "childList", addedNodes: [head], target: head }]);
  harness.flushRaf();
  assert.equal(head.clicks, 0, "config 未返回时不得 click");
  assert.equal(head.getAttribute("aria-expanded"), "false");
});

test("v060: autoExpand=false 一票否决（引擎完全不动）", async () => {
  const head = fakeHead("思考正在分析几何结构");
  const harness = load({ heads: [], config: { autoExpand: false, expandMode: "auto" } });
  harness.exportsObj.apply(fakeCtx());
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  const observer = harness.getObserver();
  observer.cb([{ type: "childList", addedNodes: [head], target: head }]);
  harness.flushRaf();
  assert.equal(head.clicks, 0, "autoExpand=false 不得 click");
  assert.equal(head.getAttribute("aria-expanded"), "false");
});

test("v060: /config 未返回前引擎不动（窗口期门）", async () => {
  const head = fakeHead("思考正在分析几何结构");
  const harness = load({ heads: [] });
  harness.exportsObj.apply(fakeCtx());
  // 故意不冲 microtask：此时 configLoaded=false
  const observer = harness.getObserver();
  observer.cb([{ type: "childList", addedNodes: [head], target: head }]);
  harness.flushRaf();
  assert.equal(head.clicks, 0, "config 未返回时不得 click");
  assert.equal(head.getAttribute("aria-expanded"), "false");
});

test("v060: 前缀判定保留（回归 probe 误伤）", () => {
  const { exportsObj } = load();
  assert.equal(exportsObj.looksLikeReasoningHeader("思考编译成功。"), true);
  assert.equal(exportsObj.looksLikeReasoningHeader("进行中改造中文思考提示词12分钟"), false);
  assert.equal(exportsObj.looksLikeReasoningHeader(""), false);
});
