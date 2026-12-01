/**
 * 客户端半的结构测试：不依赖浏览器，只验证
 *   ① 文件是合法的 ModuleLoader 入口；
 *   ② factory 能跑出 exports.apply/exports.inject；
 *   ③ apply() 真的注册了 settings.section，并且启动了自动展开（发了 /config 请求）；
 *   ④ Panel 能渲染出 vnode（不会因为引用未定义变量而炸）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const SOURCE = fs.readFileSync(new URL("../lib/client.js", import.meta.url), "utf8");

function makeReact(renders) {
  return {
    createElement(type, props, ...children) {
      renders.push(type);
      return { type, props: props ?? {}, children };
    },
    useState(initial) {
      return [typeof initial === "function" ? initial() : initial, () => {}];
    },
    useEffect(effect) {
      const cleanup = effect();
      if (typeof cleanup === "function") cleanup();
    },
  };
}

function load(sandboxExtra = {}) {
  const registry = {};
  const fetched = [];
  const renders = [];
  const React = makeReact(renders);
  const listeners = [];

  const sandbox = {
    console: { warn() {}, error() {}, log() {} },
    setTimeout: (fn) => (typeof fn === "function" ? 0 : 0),
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    fetch(url) {
      fetched.push(url);
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ ok: true, config: { autoExpand: true, expandMode: "all" }, stats: {} }),
      });
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    document: {
      readyState: "complete",
      addEventListener() {},
      querySelectorAll() {
        return [];
      },
      querySelector() {
        return null;
      },
    },
    ...sandboxExtra,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.__ModuleLoader__ = {
    load(entry) {
      registry[entry.id] = entry.factory;
    },
  };

  vm.runInNewContext(SOURCE, sandbox, { filename: "client.js" });

  const factory = registry["dsh-zh-thinking"];
  assert.ok(factory, "client.js 必须通过 window.__ModuleLoader__.load 注册");
  const exportsObj = factory((name) => {
    if (name === "react") return React;
    if (name === "styles") return { insert() { return () => {}; } };
    throw new Error(`unexpected require("${name}")`);
  });
  return { exportsObj, sandbox, fetched, renders, listeners };
}

test("client: 导出 apply/inject，且 inject 声明 slots", () => {
  const { exportsObj } = load();
  assert.equal(typeof exportsObj.apply, "function");
  // styles 是 Builtin，不是可注入 Service；inject 必须只有 slots，
  // 否则宿主会一直等待不存在的依赖 → "waiting for activation"（v0.5.1 修复）。
  assert.deepEqual([...exportsObj.inject], ["slots"]);
});

test("client: apply() 注册 settings.section 面板", () => {
  const { exportsObj } = load();
  const registered = [];
  const injected = [];
  const ctx = {
    inject(services, fn) {
      assert.deepEqual([...services], ["slots"]);
      fn();
    },
    slots: {
      inject(name, fn) {
        injected.push(name);
        fn();
      },
      register(declaration, component) {
        registered.push({ declaration, component });
        return () => {};
      },
    },
    effect(fn) {
      return fn();
    },
  };
  exportsObj.apply(ctx);
  assert.ok(injected.includes("settings.section"));
  // v0.7.1：通用设置里的快捷开关已移除（与设置页"强制闸门"重复），不再注册 settings.general.item
  assert.equal(injected.includes("settings.general.item"), false);
  assert.equal(injected.length, 1, "只注册 settings.section 一个槽");
  const panel = registered.find((r) => r.declaration.id === "zh-thinking");
  assert.ok(panel, "必须注册 zh-thinking 面板");
  assert.equal(panel.declaration.name, "settings.section");
  assert.equal(typeof panel.declaration.label(), "string");
  assert.ok(panel.declaration.label().length > 0);
  assert.equal(
    registered.some((r) => r.declaration.id === "zh-thinking-quick"),
    false,
    "不得残留 zh-thinking-quick 快捷开关",
  );
});

test("client: apply() 启动自动展开，先读 /config", async () => {
  const { exportsObj, fetched } = load();
  const ctx = {
    inject(_services, fn) {
      fn();
    },
    slots: { inject(_name, fn) { fn(); }, register() { return () => {}; } },
    effect(fn) { return fn(); },
  };
  exportsObj.apply(ctx);
  await Promise.resolve();
  await Promise.resolve();
  assert.ok(
    fetched.some((url) => String(url).includes("/zh-thinking/api/config")),
    `应该请求 /zh-thinking/api/config，实际：${JSON.stringify(fetched)}`,
  );
});

test("client: Panel 能渲染（没有未定义引用）", () => {
  const { exportsObj } = load();
  const registered = [];
  const ctx = {
    inject(_services, fn) { fn(); },
    slots: {
      inject(_name, fn) { fn(); },
      register(declaration, component) {
        registered.push({ declaration, component });
        return () => {};
      },
    },
    effect(fn) { return fn(); },
  };
  exportsObj.apply(ctx);
  const vnode = registered[0].component();
  assert.ok(vnode, "Panel 必须返回一个节点");
  // 数据还没到时的占位分支也要能渲染
  assert.ok(vnode.type, "节点必须有 type");
  assert.ok(Array.isArray(vnode.children), "createElement 桩应收到 children");
});

test("client: 不依赖 host.call（跨包 RPC 未在宿主契约中确认）", () => {
  assert.equal(SOURCE.includes("host.call"), false);
});

test("client: 折叠头判定只认前缀（针对真实 probe.jsonl 的误伤回归）", () => {
  const { exportsObj } = load();
  const looks = exportsObj.looksLikeReasoningHeader;

  // 真实命中的折叠头（来自 2026-11-28 的 survey/expand 记录）
  for (const text of [
    "思考Quoting mangled. Let me write a small .sh file instead",
    "思考I need the instruction at +0x188 = 0x1eb2a4",
    "思考So:",
    "思考Device is back and clean: uid=2000, Enforcing, uptime 136s",
    "Thinking",
  ]) {
    assert.equal(looks(text), true, `应判定为折叠头：${text}`);
  }

  // 当时被误点开的元素（会话行 / 分组标题 / 按钮文案 / 工具输出）
  for (const text of [
    "进行中改造中文思考提示词12分钟",
    "my-project进行中重构命令行参数解析4分钟进行中",
    "成功：+ dsh-zh-thinking 0.2.0",
    "展开其余 1 个会话",
    "my-project",
    "",
  ]) {
    assert.equal(looks(text), false, `不应判定为折叠头：${text}`);
  }
});
