/**
 * dsh-zh-thinking 的客户端半：自动展开思考 + 一个中文思考面板。
 *
 * 为什么自动展开要碰 DOM：宿主没有暴露"reasoning 折叠状态"的 Service 或 Event
 * （client Service 只有 layout/locale/sessions/slots/theme/timer/uiWorkspace/workspaces），
 * 折叠状态是会话视图组件自己的 React state。所以我们只能用最小侵入的方式：
 * 找 `aria-expanded="false"` / `details:not([open])` 的**折叠头**（文本里带"思考/
 * reasoning/thinking"），点开它，并且把每次命中的 DOM 摘要回传给宿主写进
 * `.state/probe.jsonl` —— 这样选择器是按实测校准的，不是猜的。
 */

window.__ModuleLoader__.load({
  id: "dsh-zh-thinking",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;

    var React = require("react");
    var h = React.createElement;

    var API = "/zh-thinking/api";
    var STORE = "__dsh_zh_thinking_client__";
    var MAX_PER_SCAN = 12;

    function store() {
      if (!window[STORE]) {
        window[STORE] = {
          expanded: new WeakSet(),       // 兼容旧字段
          watched: new WeakMap(),        // el -> 流式状态机
          programmatic: new WeakSet(),   // 我们自己 click 的元素（用户 click 检测时跳过）
          mutationQueue: [],
      configLoaded: false, // v0.7.2：/config 未返回前引擎保持 off
          userClickAt: 0,
          liveHead: null,
          rafId: 0,
          config: null,
          pending: [],
          flushTimer: 0,
          sawReport: false,
          observer: null,
          started: false,
        };
      }
      return window[STORE];
    }

    function warn(message) {
      try {
        console.warn("[zh-thinking] " + message);
      } catch {
        /* 浏览器可能没有 console */
      }
    }

    function fetchJson(url, init) {
      return fetch(url, {
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        ...init,
      }).then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      });
    }

    function post(path, body) {
      return fetchJson(API + path, { method: "POST", body: JSON.stringify(body) });
    }

    // ---------------------------------------------------------------- DOM 判定

    function textOf(node) {
      if (!node) return "";
      var text = node.textContent;
      return typeof text === "string" ? text.trim() : "";
    }

    /**
     * 折叠头的文本**以**"思考/Thinking…"开头，这是宿主自己的排版约定。
     *
     * 实测踩过的坑（见 .state/probe.jsonl 的 survey）：用"包含"判定会把
     * `wnFoaW_sessionRow`（会话行，标题里有"中文思考"）和 `GAkraW_groupSection`
     * （分组标题）也点开，把侧边栏折叠状态搞乱。所以这里只认前缀。
     */
    var REASONING_HEAD = /^(?:深度思考|思考过程|思考|思维|推理|thought|reasoning|thinking)/i;

    function looksLikeReasoningHeader(text) {
      if (typeof text !== "string") return false;
      var trimmed = text.trim();
      if (trimmed.length === 0 || trimmed.length > 400) return false;
      return REASONING_HEAD.test(trimmed);
    }

    /** 候选自身或最近 3 层祖先里，有没有"折叠头文本"。 */
    function reasoningHostOf(el) {
      var node = el;
      for (var depth = 0; depth < 4 && node; depth += 1) {
        if (looksLikeReasoningHeader(textOf(node))) return node;
        node = node.parentElement;
      }
      return null;
    }

    function describe(el) {
      var cls = "";
      try {
        cls = typeof el.className === "string" ? el.className : String(el.getAttribute?.("class") ?? "");
      } catch {
        cls = "";
      }
      return {
        tag: String(el.tagName ?? "").toLowerCase(),
        cls: cls.slice(0, 120),
        aria: el.getAttribute?.("aria-expanded") ?? "",
        text: textOf(el).slice(0, 60),
      };
    }

    // ---- 自动展开 v0.6.0：增量 + 状态机（流式展开 / 完成收起 / 用户覆盖优先）----
    //
    // 设计依据（外部先例）：nexus-ui Reasoning 的 isStreaming 开合、opencode auto 模式、
    // Cursor/DSH ReasoningRow 的单行摘要 + data-streaming。
    // 真机宿主没有暴露 reasoning 的 Service/Event，折叠态是会话组件自己的 React state，
    // 唯一可观测信号是折叠头 DOM：div[aria-expanded] + textContent（前缀"思考"）。
    // 所以用"文本是否还在变化"推断流式状态，用 rAF 增量处理代替 120ms 全页扫描。
    var ACTIVE_WINDOW_MS = 1800;   // 文本多久不变算"思考完成"
    var CLICK_COOLDOWN_MS = 260;   // 同一节点两次 click 的最小间隔（防图标跳动）
    var MAX_RETRY_CLICK = 4;       // React 持续回退时最多补 click 次数，防死循环
    var SETTLE_GRACE_MS = 320;     // 完成后延迟收起，避免瞬间闪烁

    function activeState(el) {
      var state = store();
      var entry = state.watched.get(el);
      if (!entry) {
        entry = {
          text: "", changedAt: 0, settled: false, openedByUs: false,
          clickAt: 0, retries: 0, settleAt: 0, userClosed: false, userTouched: false,
        };
        state.watched.set(el, entry);
      }
      return entry;
    }

    /** 折叠头自身或第一层后代里，真正带 aria-expanded 的控制元素。 */
    function ariaControl(head) {
      if (head.getAttribute?.("aria-expanded") != null) return head;
      try {
        return head.querySelector?.('[aria-expanded="false"], [aria-expanded="true"]') ?? null;
      } catch {
        return null;
      }
    }

    function isOpen(control) {
      return control?.getAttribute?.("aria-expanded") === "true";
    }

    /** 请求展开：带冷却 + 失败上限；click 后异步验证，被 React 回退则计失败，下次补 click。 */
    function requestOpen(head, entry) {
      var state = store();
      if (entry.userClosed) return;                       // 用户手动收起过 → 不再自动展开
      var control = ariaControl(head);
      if (!control) return;
      if (isOpen(control)) { entry.openedByUs = true; entry.retries = 0; return; }
      var now = Date.now();
      if (entry.clickAt && now - entry.clickAt < CLICK_COOLDOWN_MS) return;
      if (entry.retries >= MAX_RETRY_CLICK) return;       // 放弃，避免和 React 无限对抗
      if (state.userClickAt && now - state.userClickAt < 400) return; // 用户正在手动操作，让路
      entry.clickAt = now;
      entry.retries += 1;
      state.programmatic.add(control);
      try {
        control.click();
        // v0.6.1：真实 click 后上报，供 probe.jsonl 客观验证流式展开/图标跳动
        queueProbe(Object.assign(describe(head), {
          how: "auto-open",
          mode: String(state.config?.expandMode ?? "auto"),
          tries: entry.retries,
          streaming: entry.settleAt === 0,
        }));
      } catch (error) {
        warn("click failed: " + (error?.message ?? error));
        state.programmatic.delete(control);
        return;
      }
      window.setTimeout(function () {
        state.programmatic.delete(control);
        if (isOpen(control)) { entry.openedByUs = true; entry.retries = 0; }
      }, 0);
    }

    /** 请求收起：只收我们自己展开、且用户没接管的块。 */
    function requestClose(head, entry) {
      if (!entry.openedByUs || entry.userClosed) return;
      var control = ariaControl(head);
      if (!control || !isOpen(control)) { entry.openedByUs = false; return; }
      var state = store();
      var now = Date.now();
      if (entry.clickAt && now - entry.clickAt < CLICK_COOLDOWN_MS) return;
      entry.clickAt = now;
      state.programmatic.add(control);
      try {
        control.click();
        // v0.6.1：完成收起也上报，验证 auto 模式的"完成后收起"
        queueProbe(Object.assign(describe(head), {
          how: "auto-close",
          mode: String(state.config?.expandMode ?? "auto"),
          streaming: false,
        }));
      } catch {
        state.programmatic.delete(control);
        return;
      }
      window.setTimeout(function () {
        state.programmatic.delete(control);
        entry.openedByUs = false;
      }, 0);
    }

    /** 处理一个候选折叠头：根据文本变化推断流式/完成，展开或收起。 */
    function handleHead(head, mode, now) {
      var entry = activeState(head);
      var text = textOf(head);
      if (text !== entry.text) {
        entry.text = text;
        entry.changedAt = now;
        entry.settled = false;
        entry.settleAt = 0;
      }
      var streaming = now - entry.changedAt < ACTIVE_WINDOW_MS;
      if (streaming) {
        if (mode === "off") return;
        if (mode === "live") {                    // live 模式只展开最近一个活跃块
          var state = store();
          if (state.liveHead && state.liveHead !== head) requestClose(state.liveHead, activeState(state.liveHead));
          state.liveHead = head;
        }
        requestOpen(head, entry);
      } else if (!entry.settled && entry.openedByUs) {
        if (mode === "all") { entry.settled = true; return; } // all 模式保持展开（旧行为）
        if (!entry.settleAt) entry.settleAt = now + SETTLE_GRACE_MS;
        if (now >= entry.settleAt) {
          entry.settled = true;
          requestClose(head, entry);
        }
      }
    }

    /** 在节点（含自身）里找出 reasoning 折叠头并交给 handleHead。 */
    function processNode(node, mode, now) {
      if (!node || node.nodeType !== 1) return;
      var head = reasoningHostOf(node);
      if (head) handleHead(head, mode, now);
    }

    function queueProbe(hit) {
      var state = store();
      state.pending.push(hit);
      if (state.flushTimer !== 0) return;
      state.flushTimer = window.setTimeout(function () {
        state.flushTimer = 0;
        var hits = state.pending.splice(0, 20);
        if (hits.length === 0) return;
        post("/probe", { kind: "expand", hits: hits }).catch(function () {});
      }, 1200);
    }

    /** 首次运行汇报一次"现场勘察"（保留，供离线校准）。 */
    function reportSurvey() {
      var state = store();
      if (state.sawReport) return;
      state.sawReport = true;
      var root = document.querySelector("main") ?? document.body;
      if (!root) return;
      var hits = [];
      try {
        var nodes = root.querySelectorAll('[aria-expanded], details');
        for (var i = 0; i < nodes.length && hits.length < 20; i += 1) {
          var el = nodes[i];
          if (!reasoningHostOf(el) && !looksLikeReasoningHeader(textOf(el))) continue;
          hits.push(describe(el));
        }
      } catch {
        return;
      }
      post("/probe", { kind: "survey", hits: hits, note: "autoExpand v0.6.0 增量勘察" }).catch(function () {});
    }

    /** 首屏/切会话时，对已存在的折叠头做一次增量初始化（不重复 click）。 */
    function seedExisting(mode) {
      var root = document.querySelector("main") ?? document.body;
      if (!root) return;
      var now = Date.now();
      var nodes;
      try {
        nodes = root.querySelectorAll('[aria-expanded="false"], details:not([open])');
      } catch {
        return;
      }
      for (var i = 0; i < nodes.length && i < MAX_PER_SCAN; i += 1) {
        if (reasoningHostOf(nodes[i])) handleHead(nodes[i], mode, now);
      }
    }

    /**
     * 增量 MutationObserver：不再每 120ms 全页扫描。
     * - childList：新增节点里若有折叠头 → 立即处理（流式刚出现就展开）
     * - characterData：文本变化 → 更新活跃状态（流式自检）
     * 用 rAF 合帧，一帧最多处理一次，把延迟从 ~120ms 降到 ~16ms。
     */
    function startAutoExpand() {
      var state = store();
      if (state.started) return;
      state.started = true;

      var getMode = function () {
        var cfg = state.config ?? {};
        // v0.7.2 三重门：
        // ① /config 未返回前不动（窗口期不展开，避免与冲突插件抢思考块）
        // ② autoExpand 总开关一票否决——面板"自动展开每条 reasoning"真正生效（此前未被引擎读取）
        // ③ expandMode 显式值优先；缺省 auto（流式展开，完成收起）
        if (!state.configLoaded) return "off";
        if (cfg.autoExpand === false) return "off";
        var m = cfg.expandMode;
        if (m === "off" || m === "never" || m === "live" || m === "all") return m;
        return "auto"; // 默认：流式展开，完成收起
      };

      var flush = function () {
        state.rafId = 0;
        var mode = getMode();
        var now = Date.now();
        var queue = state.mutationQueue.splice(0, 200);
        for (var i = 0; i < queue.length; i += 1) {
          var record = queue[i];
          if (record.added) {
            for (var j = 0; j < record.added.length; j += 1) processNode(record.added[j], mode, now);
          }
          if (record.target) processNode(record.target.parentElement ?? record.target, mode, now);
        }
      };

      var schedule = function () {
        if (state.rafId !== 0) return;
        if (typeof requestAnimationFrame === "function") state.rafId = requestAnimationFrame(flush);
        else state.rafId = window.setTimeout(flush, 16);
      };

      // 用户手动点击检测：我们自己的 click 在 programmatic 集合里，跳过。
      document.addEventListener("click", function (event) {
        var el = event.target;
        if (!el || state.programmatic.has(el)) return;
        var head = reasoningHostOf(el);
        if (!head) return;
        state.userClickAt = Date.now();
        var entry = activeState(head);
        entry.userClosed = !isOpen(ariaControl(head)); // 用户把它收起了
        entry.userTouched = true;
      }, true);

      if (typeof MutationObserver === "function") {
        state.observer = new MutationObserver(function (records) {
          if (getMode() === "off") return;
          for (var i = 0; i < records.length; i += 1) {
            var r = records[i];
            state.mutationQueue.push({
              added: r.type === "childList" ? Array.prototype.slice.call(r.addedNodes) : null,
              target: r.type === "characterData" ? r.target : null,
            });
          }
          schedule();
        });
        state.observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      } else {
        window.setInterval(function () { seedExisting(getMode()); }, 500);
      }

      // 配置与首屏初始化并行，不互相等待（降低打开对话的延迟）。
      fetchJson(API + "/config")
        .then(function (payload) {
          state.config = payload?.config ?? {};
          state.configLoaded = true;
          reportSurvey();
          seedExisting(getMode());
        })
        .catch(function () {
          state.config = {};
          state.configLoaded = true;
          reportSurvey();
          seedExisting(getMode());
        });
    }

    // ------------------------------------------------------- 面板样式（theme tokens）
    // v0.5.0：从全 inline style 改为 class + DSH theme token，亮/暗主题自动适配。
    // 所有 var() 都带 fallback，老宿主缺 token 时也不会塌。
    var stylesApi = null;
    try {
      stylesApi = require("styles");
    } catch (e) {
      stylesApi = null;
    }

    var CSS = [
      ".zt-panel{display:flex;flex-direction:column;gap:12px;padding:4px 2px 20px;font-size:13px;color:var(--dsw-alias-label-primary,#e6e6e6);}",
      ".zt-header{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;}",
      ".zt-title{font-size:16px;font-weight:650;letter-spacing:.2px;}",
      ".zt-subtitle{font-size:11px;opacity:.6;margin-top:2px;}",
      ".zt-badges{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;}",
      ".zt-badge{font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.25));background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.08));}",
      ".zt-badge-ok{color:var(--dsw-alias-state-success-primary,#3aa675);}",
      ".zt-badge-err{color:var(--dsw-alias-state-error-primary,#c0504d);}",
      ".zt-badge-warn{color:var(--dsw-alias-state-warn-primary,#c9a227);}",
      ".zt-tabs{display:flex;gap:4px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.2));}",
      ".zt-tab{appearance:none;border:0;background:transparent;color:inherit;font:inherit;font-size:12.5px;padding:7px 12px;cursor:pointer;border-bottom:2px solid transparent;opacity:.68;}",
      ".zt-tab:hover{opacity:1;}",
      ".zt-tab-active{opacity:1;border-bottom-color:var(--dsw-alias-brand-primary,#4c8bf5);font-weight:600;}",
      ".zt-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(118px,1fr));gap:8px;}",
      ".zt-stat{padding:10px 12px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.2));border-radius:10px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.06));}",
      ".zt-stat-val{font-size:20px;font-weight:650;line-height:1.1;}",
      ".zt-stat-label{font-size:11px;opacity:.65;margin-top:3px;}",
      ".zt-note{font-size:11.5px;opacity:.66;line-height:1.5;}",
      ".zt-charts{display:grid;grid-template-columns:1fr 1fr;gap:12px;}",
      "@media(max-width:560px){.zt-charts{grid-template-columns:1fr;}}",
      ".zt-card{border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.2));border-radius:10px;padding:10px 12px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.06));}",
      ".zt-card-title{font-size:12px;font-weight:600;margin-bottom:6px;}",
      ".zt-bars{display:flex;align-items:flex-end;gap:2px;height:40px;}",
      ".zt-bar{flex:1;border-radius:2px;min-height:3px;}",
      ".zt-bar-label{display:flex;justify-content:space-between;font-size:10px;opacity:.5;margin-top:3px;}",
      ".zt-section{border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.2));border-radius:10px;overflow:hidden;}",
      ".zt-section-head{width:100%;text-align:left;appearance:none;border:0;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.06));color:inherit;font:inherit;font-size:12.5px;font-weight:600;padding:9px 12px;cursor:pointer;}",
      ".zt-section-body{padding:6px 12px 10px;display:flex;flex-direction:column;}",
      ".zt-toggle{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 0;font-size:12.5px;}",
      // 开关按钮：对齐 DSH 原生设置项的胶囊开关形态（40×22、knob 16、0.18s 过渡、brand 激活色）
      // 原生实测（work/tmp/ztt-switch-zoom.png / ztt-switch-on.png）：无描边胶囊 44×24、
      // knob 20 纯白、关闭态轨道 #d9d9d9、开启态轨道黑（brand token 实测即 #0f1115）。
      ".zt-switch{position:relative;flex:none;width:44px;height:24px;border-radius:12px;border:none;background:var(--dsw-alias-border-l1,#d9d9d9);cursor:pointer;padding:0;appearance:none;transition:background .18s ease;}",
      ".zt-switch-knob{position:absolute;top:2px;left:2px;width:20px;height:20px;border-radius:50%;background:#fff;transition:left .18s ease;}",
      ".zt-switch-on{background:var(--dsw-alias-brand-primary,#0f1115);}",
      ".zt-switch-on .zt-switch-knob{left:22px;}",
      ".zt-switch:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4c8bf5);outline-offset:2px;}",
      ".zt-hint{opacity:.55;font-size:11px;}",
      ".zt-field{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 0;font-size:12.5px;}",
      ".zt-input{width:86px;padding:3px 6px;font:inherit;font-size:12px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.25));border-radius:6px;background:var(--dsw-alias-bg-base,transparent);color:inherit;}",
      ".zt-select{padding:3px 6px;font:inherit;font-size:12px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.25));border-radius:6px;background:var(--dsw-alias-bg-base,transparent);color:inherit;}",
      ".zt-row{display:flex;align-items:baseline;justify-content:space-between;gap:10px;padding:5px 0;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.14));font-size:12px;}",
      ".zt-mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;}",
      ".zt-list{display:flex;flex-direction:column;}",
      ".zt-event{display:flex;flex-direction:column;gap:3px;padding:7px 0;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.14));font-size:12px;}",
      ".zt-sample-details{margin-top:2px;}",
      ".zt-sample-summary{cursor:pointer;font-size:11px;opacity:.75;user-select:none;}",
      ".zt-sample-summary:hover{opacity:.95;}",
      ".zt-sample-full{margin:4px 0 0;padding:6px 8px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.14));border-radius:6px;font-size:11px;opacity:.85;max-height:220px;overflow-y:auto;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.05));}",
      ".zt-event-meta{opacity:.6;font-size:11px;}",
      ".zt-kind{display:inline-block;padding:1px 6px;border-radius:4px;font-size:10.5px;font-weight:600;margin-right:6px;}",
      ".zt-kind-good{color:var(--dsw-alias-state-success-primary,#3aa675);}",
      ".zt-kind-warn{color:var(--dsw-alias-state-warn-primary,#c9a227);}",
      ".zt-kind-bad{color:var(--dsw-alias-state-error-primary,#c0504d);}",
      ".zt-tools{display:flex;gap:8px;flex-wrap:wrap;}",
      ".zt-btn{appearance:none;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.25));background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.06));color:inherit;font:inherit;font-size:12px;padding:6px 12px;border-radius:7px;cursor:pointer;}",
      ".zt-btn:hover{border-color:var(--dsw-alias-brand-primary,#4c8bf5);}",
      ".zt-btn-danger{color:var(--dsw-alias-state-error-primary,#c0504d);}",
      ".zt-textarea{width:100%;min-height:76px;resize:vertical;padding:8px;font:inherit;font-size:12px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.25));border-radius:7px;background:var(--dsw-alias-bg-base,transparent);color:inherit;box-sizing:border-box;}",
      ".zt-result{margin-top:8px;padding:8px 10px;border-radius:7px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.08));font-size:12px;line-height:1.55;}",
      ".zt-final{margin-top:10px;padding-top:9px;border-top:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.18));}",
      // v0.8.4：终审角标与诊断行 —— 让"被判死"和"凭什么判死"出现在同一处
      ".zt-stage{margin-left:6px;font-size:10px;line-height:1.6;padding:0 5px;border-radius:4px;color:var(--dsw-alias-state-warn-primary);border:1px solid var(--dsw-alias-state-warn-primary);opacity:.85;}",
      ".zt-why{margin-top:3px;font-size:11px;line-height:1.55;opacity:.72;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-word;}",
      ".zt-status{font-size:11.5px;min-height:16px;opacity:.8;}",
    ].join("\n");

    function installCss(ctx) {
      var dispose = null;
      try {
        if (stylesApi && typeof stylesApi.insert === "function") dispose = stylesApi.insert(CSS);
      } catch (e) {
        dispose = null;
      }
      if (!dispose && typeof document !== "undefined" && document.head) {
        try {
          var tag = document.createElement("style");
          tag.setAttribute("data-zh-thinking", "1");
          tag.textContent = CSS;
          document.head.appendChild(tag);
          dispose = function () {
            try {
              if (tag.parentNode) tag.parentNode.removeChild(tag);
            } catch (e) {
              /* ignore */
            }
          };
        } catch (e) {
          dispose = null;
        }
      }
      if (dispose && ctx && typeof ctx.effect === "function") {
        try {
          ctx.effect(function () { return dispose; }, "zh-thinking: panel styles");
        } catch (e) {
          /* ignore */
        }
      }
      return dispose;
    }

    // ------------------------------------------------------------------ 面板

    function fmtPercent(value) {
      if (typeof value !== "number" || !Number.isFinite(value)) return "—";
      return Math.round(value * 1000) / 10 + "%";
    }

    function kfmt(value) {
      var n = Number(value) || 0;
      return n >= 1000 ? Math.round(n / 100) / 10 + "k" : String(n);
    }

    function StatCard(value, label) {
      return h(
        "div",
        { className: "zt-stat" },
        h("div", { className: "zt-stat-val" }, value),
        h("div", { className: "zt-stat-label" }, label),
      );
    }

    function Row(props) {
      return h(
        "div",
        { className: "zt-row" },
        h("span", { style: { opacity: 0.75 } }, props.label),
        h("span", { className: "zt-mono" }, props.value),
      );
    }

    /** 通用柱状图：24 小时与近 7 天共用；颜色 = 中文率。 */
    function Bars(props) {
      var rows = Array.isArray(props.rows) ? props.rows : [];
      var max = 1;
      for (var i = 0; i < rows.length; i += 1) max = Math.max(max, Number(rows[i].calls) || 0);
      return h(
        "div",
        { className: "zt-bars" },
        rows.map(function (cell) {
          var calls = Number(cell.calls) || 0;
          var rate = cell.rate;
          var color =
            calls === 0
              ? "var(--dsw-alias-state-idle-primary,rgba(127,127,127,.18))"
              : typeof rate !== "number"
                ? "var(--dsw-alias-state-warn-primary,#c9a227)"
                : rate >= 0.999
                  ? "var(--dsw-alias-state-success-primary,#3aa675)"
                  : rate >= 0.5
                    ? "var(--dsw-alias-state-warn-primary,#c9a227)"
                    : "var(--dsw-alias-state-error-primary,#c0504d)";
          var label = cell.hour != null ? cell.hour + " 时" : String(cell.date ?? "");
          return h("div", {
            key: props.keyPrefix + label,
            className: "zt-bar",
            title: label + "：" + calls + " 次调用，中文率 " + fmtPercent(rate),
            style: { height: Math.round(3 + (calls / max) * 36) + "px", background: color },
          });
        }),
      );
    }

    function Toggle(props) {
      var on = props.checked === true;
      return h(
        "div",
        { className: "zt-toggle" },
        h("span", null, props.label),
        props.hint ? h("span", { className: "zt-hint" }, props.hint) : null,
        h(
          "button",
          {
            type: "button",
            role: "switch",
            "aria-checked": on,
            className: "zt-switch" + (on ? " zt-switch-on" : ""),
            onClick: function () {
              props.onChange(!on);
            },
          },
          h("span", { className: "zt-switch-knob" }),
        ),
      );
    }

    function NumberField(props) {
      return h(
        "label",
        { className: "zt-field" },
        h("span", null, props.label),
        h("input", {
          className: "zt-input",
          type: "number",
          min: props.min,
          max: props.max,
          step: props.step,
          defaultValue: String(props.value),
          key: props.label + String(props.value),
          onBlur: function (event) {
            var n = Number(event.target.value);
            if (Number.isFinite(n) && n !== props.value) props.onSave(n);
          },
        }),
      );
    }

    function Section(props) {
      return h(
        "div",
        { className: "zt-section" },
        h(
          "button",
          { type: "button", className: "zt-section-head", onClick: props.onToggle },
          (props.open ? "▾ " : "▸ ") + props.title,
        ),
        props.open ? h("div", { className: "zt-section-body" }, props.children) : null,
      );
    }

    var TABS = [
      { id: "overview", label: "概览" },
      { id: "settings", label: "设置" },
      { id: "events", label: "事件" },
      { id: "tools", label: "工具" },
    ];

    function Panel() {
      var dataHook = React.useState(null);
      var data = dataHook[0];
      var setData = dataHook[1];
      var statusHook = React.useState("");
      var status = statusHook[0];
      var setStatus = statusHook[1];
      var tabHook = React.useState("overview");
      var tab = tabHook[0];
      var setTab = tabHook[1];
      var secHook = React.useState({ gate: true, expand: true, judge: false, breaker: false, log: false });
      var secs = secHook[0];
      var setSecs = secHook[1];
      var jtHook = React.useState("");
      var jt = jtHook[0];
      var setJt = jtHook[1];
      var jrHook = React.useState(null);
      var jr = jrHook[0];
      var setJr = jrHook[1];
      var clrHook = React.useState(false);
      var clr = clrHook[0];
      var setClr = clrHook[1];

      // 只用 useState/useEffect：宿主 Builtin 只承诺这两个 hook 一定存在。
      React.useEffect(function () {
        var alive = true;
        function load() {
          fetchJson(API + "/stats")
            .then(function (payload) {
              if (!alive) return;
              setData(payload);
              if (payload && payload.config) store().config = payload.config;
            })
            .catch(function (error) {
              if (!alive) return;
              setStatus("读取统计失败：" + (error && error.message ? error.message : error));
            });
        }
        load();
        var timer = window.setInterval(load, 5000);
        return function () {
          alive = false;
          window.clearInterval(timer);
        };
      }, []);

      function flash(message) {
        setStatus(message);
        window.setTimeout(function () {
          setStatus("");
        }, 1800);
      }

      function save(patch) {
        post("/config", patch)
          .then(function (payload) {
            var next = payload && payload.config ? payload.config : {};
            store().config = next;
            setData(function (prev) {
              return prev ? Object.assign({}, prev, { config: next }) : prev;
            });
            flash("已保存，下一次调用生效");
          })
          .catch(function (error) {
            flash("保存失败：" + (error && error.message ? error.message : error));
          });
      }

      function toggleSec(key) {
        var next = {};
        for (var k in secs) if (Object.prototype.hasOwnProperty.call(secs, k)) next[k] = secs[k];
        next[key] = !next[key];
        setSecs(next);
      }

      function runJudge() {
        post("/judge", { text: jt })
          .then(function (payload) {
            setJr(payload && payload.ok ? payload : null);
            if (!payload || !payload.ok) flash("判定失败：" + (payload && payload.error ? payload.error : "未知错误"));
          })
          .catch(function (error) {
            flash("判定失败：" + (error && error.message ? error.message : error));
          });
      }

      function clearEvents() {
        post("/clear", { confirm: true })
          .then(function (payload) {
            if (payload && payload.ok) {
              setClr(false);
              flash("已清空" + (payload.archived ? "，归档为 " + payload.archived : ""));
              fetchJson(API + "/stats").then(setData).catch(function () {});
            } else {
              flash("清空失败：" + (payload && payload.error ? payload.error : "未知错误"));
            }
          })
          .catch(function (error) {
            flash("清空失败：" + (error && error.message ? error.message : error));
          });
      }

      function exportEvents() {
        try {
          var a = document.createElement("a");
          a.href = API + "/export";
          a.download = "zh-thinking-events.json";
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          flash("已开始下载事件 JSON");
        } catch (error) {
          flash("导出失败：" + (error && error.message ? error.message : error));
        }
      }

      var header = h(
        "div",
        { className: "zt-header" },
        h(
          "div",
          null,
          h("div", { className: "zt-title" }, "中文思考 · 控制台"),
          h("div", { className: "zt-subtitle" }, "llm/stream 强制闸门 · 自动展开 · 统计面板"),
        ),
        h(
          "div",
          { className: "zt-badges" },
          h("span", { className: "zt-badge" }, "v" + String(data?.version ?? "?")),
          h(
            "span",
            { className: "zt-badge " + (data?.ok ? "zt-badge-ok" : "zt-badge-err") },
            data?.ok ? "● 在线" : "○ 离线",
          ),
        ),
      );

      var tabbar = h(
        "div",
        { className: "zt-tabs" },
        TABS.map(function (item) {
          return h(
            "button",
            {
              type: "button",
              key: item.id,
              className: "zt-tab" + (tab === item.id ? " zt-tab-active" : ""),
              onClick: function () {
                setTab(item.id);
              },
            },
            item.label,
          );
        }),
      );

      if (!data) {
        return h(
          "div",
          { className: "zt-panel" },
          header,
          h("div", { className: "zt-status" }, status || "正在读取中文思考统计…"),
        );
      }

      var stats = data.stats ?? {};
      var config = data.config ?? {};
      var runtime = data.runtime ?? null;
      var calls = Number(stats.calls ?? 0);
      var retries = Number(stats.retries ?? 0);
      var gaveUp = Number(stats.gaveUp ?? 0);
      var discarded = Number(stats.discardedChars ?? 0);
      var openers = Array.isArray(stats.topOpeners) ? stats.topOpeners : [];
      var models = Array.isArray(stats.byModel) ? stats.byModel : [];
      var recent = Array.isArray(stats.recent) ? stats.recent : [];
      var remain = Number(runtime?.cooldownRemainingMs ?? 0);

      var content = null;
      if (tab === "overview") {
        content = h(
          "div",
          { style: { display: "flex", flexDirection: "column", gap: 12 } },
          h(
            "div",
            { className: "zt-grid" },
            StatCard(String(retries + gaveUp), "拦下的英文思考"),
            StatCard(fmtPercent(stats.firstSentenceChineseRate), "首句即中文"),
            StatCard(fmtPercent(stats.finalChineseRate), "最终中文率"),
            StatCard(kfmt(discarded), "丢弃字符"),
          ),
          h(
            "div",
            { className: "zt-note" },
            "共 " +
              calls +
              " 次调用；空思考块 " +
              Number(stats.emptyReasoning ?? 0) +
              " 次；重采样成功 " +
              Number(stats.okAfterRetry ?? 0) +
              "/" +
              Number(stats.retries ?? 0) +
              (stats.retrySuccessRate != null ? "（成功率 " + fmtPercent(stats.retrySuccessRate) + "）" : "") +
              "；终审拦截（中文开头英文正文）" +
              Number(stats.fullRetries ?? 0) +
              "；两次都英文 " +
              gaveUp +
              " 次；丢弃思考 ≈" +
              kfmt(discarded) +
              " 字符 ≈" +
              Number(stats.discardedTokensEst ?? 0) +
              " tok（估算）。状态目录 " +
              String(data.stateDir ?? "") +
              "。",
          ),
          h(
            "div",
            { className: "zt-charts" },
            h(
              "div",
              { className: "zt-card" },
              h("div", { className: "zt-card-title" }, "24 小时分布"),
              h(Bars, { rows: stats.hourly, keyPrefix: "h" }),
              h("div", { className: "zt-bar-label" }, h("span", null, "0 时"), h("span", null, "23 时")),
            ),
            h(
              "div",
              { className: "zt-card" },
              h("div", { className: "zt-card-title" }, "近 7 天趋势"),
              h(Bars, { rows: stats.daily, keyPrefix: "d" }),
              h("div", { className: "zt-bar-label" }, h("span", null, "7 天前"), h("span", null, "今天")),
            ),
          ),
          h(
            "div",
            { className: "zt-card" },
            h("div", { className: "zt-card-title" }, "被丢弃的英文开场 Top"),
            openers.length === 0
              ? h("div", { className: "zt-note" }, "还没有被丢弃的样本——说明模型一直很听话。")
              : h(
                  "div",
                  { className: "zt-list" },
                  openers.map(function (item) {
                    return h(Row, { key: item.opener, label: "“" + item.opener + " …”", value: "×" + item.count });
                  }),
                ),
          ),
          h(
            "div",
            { className: "zt-card" },
            h("div", { className: "zt-card-title" }, "按模型统计"),
            models.length === 0
              ? h("div", { className: "zt-note" }, "暂无数据。")
              : h(
                  "div",
                  { className: "zt-list" },
                  models.slice(0, 10).map(function (item) {
                    // v0.7.3：补上空思考率与重采样成功率，选模型时有依据。
                    var bits = [item.calls + " 次", "中文率 " + fmtPercent(item.rate)];
                    if (item.retries > 0 && item.retryRate != null) bits.push("重采样成功 " + fmtPercent(item.retryRate));
                    if (item.empty > 0 && item.emptyRate != null) bits.push("空思考 " + Math.round(item.emptyRate * 100) + "%");
                    return h(Row, {
                      key: item.key,
                      label: item.key,
                      value: bits.join(" / "),
                    });
                  }),
                ),
          ),
        );
      } else if (tab === "settings") {
        content = h(
          "div",
          { style: { display: "flex", flexDirection: "column", gap: 8 } },
          h(
            Section,
            { title: "强制闸门", open: secs.gate, onToggle: function () { toggleSec("gate"); } },
            h(Toggle, {
              label: "开启 llm/stream 强制校验",
              hint: "保存后下一次调用生效",
              checked: config.gate !== false,
              onChange: function (value) {
                save({ gate: value });
              },
            }),
            h(Toggle, {
              label: "注入中文思考提示词",
              hint: "便宜的第一道闸门",
              checked: config.prompt !== false,
              onChange: function (value) {
                save({ prompt: value });
              },
            }),
            h(Toggle, {
              label: "启用 /zh-thinking 命令",
              checked: config.command !== false,
              onChange: function (value) {
                save({ command: value });
              },
            }),
            h(Toggle, {
              label: "全文终审（拦中文开头英文正文）",
              hint: "中文判出后继续扣完整个思考块，块尾按全文语言占比终审；多扣的 token 换彻底拦截",
              checked: config.fullScan !== false,
              onChange: function (value) {
                save({ fullScan: value });
              },
            }),
            h(Toggle, {
              label: "观察模式（dryRun，只记不丢）",
              hint: "判定照跑、结论照记，但绝不丢弃也不重采样：事件里记 dry-run + 本该丢弃的字符数。改判据前先用它拿一周真实流量看命中率与误杀率。",
              checked: config.dryRun === true,
              onChange: function (value) {
                save({ dryRun: value });
              },
            }),
          ),
          h(
            Section,
            { title: "自动展开思考", open: secs.expand, onToggle: function () { toggleSec("expand"); } },
            h(Toggle, {
              label: "自动展开每条 reasoning",
              hint: "DOM 级实现，点开宿主折叠头",
              checked: config.autoExpand !== false,
              onChange: function (value) {
                save({ autoExpand: value });
                // v0.6.0：旧 scan() 已移除，改走增量引擎的首屏播种。
                if (value) window.setTimeout(function () { seedExisting(config.expandMode ?? "auto"); }, 120);
              },
            }),
            h(
              "label",
              { className: "zt-field" },
              h("span", null, "展开范围"),
              h(
                "select",
                {
                  className: "zt-select",
                  value: config.expandMode ?? "auto",
                  onChange: function (event) {
                    save({ expandMode: event.target.value });
                  },
                },
                h("option", { value: "auto" }, "智能（流式展开，完成收起）"),
                h("option", { value: "all" }, "全部（历史 + 实时）"),
                h("option", { value: "live" }, "仅最新一条"),
                h("option", { value: "off" }, "关闭"),
              ),
            ),
          ),
          h(
            Section,
            { title: "判定参数", open: secs.judge, onToggle: function () { toggleSec("judge"); } },
            h(NumberField, {
              label: "探测窗字符数",
              min: 16, max: 4096, value: config.probeChars ?? 256,
              onSave: function (v) { save({ probeChars: v }); },
            }),
            h(NumberField, {
              label: "汉字阈值",
              min: 1, max: 64, value: config.minHan ?? 3,
              onSave: function (v) { save({ minHan: v }); },
            }),
            h(NumberField, {
              label: "最大尝试次数",
              min: 1, max: 4, value: config.maxAttempts ?? 2,
              onSave: function (v) { save({ maxAttempts: v }); },
            }),
            h(NumberField, {
              label: "中文密度阈值",
              hint: "窗口内汉字占比低于此值不认中文（0=关闭密度防线）",
              min: 0, max: 0.9, step: 0.05, value: config.cjkRatio ?? 0.25,
              onSave: function (v) { save({ cjkRatio: v }); },
            }),
            h(NumberField, {
              label: "全文终审上限（字符）",
              hint: "全文扫描的累计窗口上限，超过按已有文本终审",
              min: 2048, max: 65536, value: config.scanKeep ?? 16384,
              onSave: function (v) { save({ scanKeep: v }); },
            }),
          ),
          h(
            Section,
            { title: "熔断与日志", open: secs.breaker, onToggle: function () { toggleSec("breaker"); } },
            h(NumberField, {
              label: "连续判死阈值",
              min: 1, max: 50, value: config.breaker ?? 3,
              onSave: function (v) { save({ breaker: v }); },
            }),
            h(NumberField, {
              label: "冷却秒数",
              min: 60, max: 86400, value: Math.round((config.cooldownMs ?? 600000) / 1000),
              onSave: function (v) { save({ cooldownMs: v * 1000 }); },
            }),
            h(Row, { label: "当前连续判死", value: (runtime?.streak ?? 0) + " / " + (config.breaker ?? 3) }),
            h(Row, { label: "冷却剩余", value: remain > 0 ? Math.ceil(remain / 1000) + " 秒" : "无" }),
            h(Toggle, {
              label: "记录事件日志",
              hint: "关闭后不再写 events.jsonl",
              checked: config.log !== false,
              onChange: function (value) { save({ log: value }); },
            }),
            h(Toggle, {
              label: "保留被丢弃思考的全文",
              hint: "隐私开关，默认关。开启后 retry/熔断事件额外存 ≤4096 字符全文，仅供面板查看",
              checked: config.keepDroppedSample === true,
              onChange: function (value) { save({ keepDroppedSample: value }); },
            }),
          ),
        );
      } else if (tab === "events") {
        content = h(
          "div",
          { className: "zt-card" },
          h("div", { className: "zt-card-title" }, "最近事件（重采样 / 熔断 / 成功 / 异常）"),
          recent.length === 0
            ? h("div", { className: "zt-note" }, "暂无事件。")
            : h(
                "div",
                { className: "zt-list" },
                recent.map(function (item, index) {
                  var kind = String(item.kind ?? "");
                  var tone =
                    kind === "ok" || kind === "ok-after-retry"
                      ? "zt-kind-good"
                      : kind === "gave-up" || kind === "error"
                        ? "zt-kind-bad"
                        : "zt-kind-warn";
                  var when = item.t ? String(item.t).slice(11, 19) : item.at ? new Date(item.at).toLocaleTimeString() : "";
                  return h(
                    "div",
                    { className: "zt-event", key: String(index) + kind },
                    h(
                      "div",
                      null,
                      h("span", { className: "zt-kind " + tone }, kind),
                      item.stage === "full"
                        ? h("span", { className: "zt-stage", title: "全文终审拦截（开头是中文，正文英文主导）" }, "终审")
                        : null,
                      h("span", { className: "zt-mono", style: { opacity: 0.7 } }, when),
                      item.model ? h("span", { style: { opacity: 0.6 } }, " · " + item.model) : null,
                    ),
                    item.firstSample
                      ? h("div", { className: "zt-mono", style: { opacity: 0.82, wordBreak: "break-word" } }, item.firstSample)
                      : null,
                    item.fullWhy
                      ? h(
                          "div",
                          { className: "zt-why" },
                          "终审依据：汉字 " + item.fullWhy.han + "（占比 " + Math.round((item.fullWhy.hanRatio || 0) * 100) + "%）" +
                            " · 纯英文句字符 " + Math.round((item.fullWhy.englishShare || 0) * 100) + "%" +
                            " · 行占比 " + Math.round((item.fullWhy.englishLineShare || 0) * 100) + "%" +
                            "（" + item.fullWhy.englishLines + "/" + item.fullWhy.lines + " 行）" +
                            (item.fullWhy.why ? " · " + item.fullWhy.why : ""),
                        )
                      : null,
                    item.message ? h("div", { style: { opacity: 0.7 } }, item.message) : null,
                    // v0.7.4：keepDroppedSample 开启时，被丢弃思考的全文用原生 details 展开
                    item.droppedSample
                      ? h(
                          "details",
                          { className: "zt-sample-details" },
                          h("summary", { className: "zt-sample-summary" }, "被丢弃思考全文（" + item.droppedSample.length + " 字）"),
                          h("div", { className: "zt-mono zt-sample-full", style: { wordBreak: "break-word", whiteSpace: "pre-wrap" } }, item.droppedSample),
                        )
                      : null,
                  );
                }),
              ),
        );
      } else {
        content = h(
          "div",
          { style: { display: "flex", flexDirection: "column", gap: 12 } },
          h(
            "div",
            { className: "zt-card" },
            h("div", { className: "zt-card-title" }, "判定测试"),
            h("div", { className: "zt-note", style: { marginBottom: 6 } }, "粘贴一段思考文本，看它会被判成中文还是英文。不会消耗模型调用。"),
            h("textarea", {
              className: "zt-textarea",
              value: jt,
              placeholder: "例如：Let me check the file first…",
              onChange: function (event) { setJt(event.target.value); },
            }),
            h(
              "div",
              { className: "zt-tools", style: { marginTop: 8 } },
              h("button", { type: "button", className: "zt-btn", onClick: runJudge }, "测试判定"),
            ),
            jr
              ? h(
                  "div",
                  { className: "zt-result" },
                  h("div", { style: { fontWeight: 600, marginBottom: 4 } }, "开头判定：" + jr.verdict + " — " + jr.action),
                  h("div", { className: "zt-note" }, "汉字 " + jr.han + " · 英文词 " + jr.words + " · 字母 " + jr.latinLetters + " · 干净字符 " + jr.cleanLength),
                  Array.isArray(jr.reasons)
                    ? h("div", { style: { marginTop: 4 } }, jr.reasons.map(function (r, i) { return h("div", { key: i }, "· " + r); }))
                    : null,
                  jr.final
                    ? h(
                        "div",
                        { className: "zt-final" },
                        h(
                          "div",
                          { style: { fontWeight: 600, marginBottom: 4 } },
                          "全文终审：" + jr.final.verdict + (jr.final.verdict === "latin" ? " — 整段丢弃重采样" : " — 放行"),
                        ),
                        h(
                          "div",
                          { className: "zt-note" },
                          "汉字 " + jr.final.han + "（占比 " + Math.round(jr.final.hanRatio * 100) + "%）· 纯英文句 " +
                            Math.round(jr.final.englishShare * 100) + "%（" + jr.final.englishLines + "/" + jr.final.lines + " 行 = " +
                            Math.round(jr.final.englishLineShare * 100) + "%）· 字母 " + jr.final.latinLetters,
                        ),
                        h("div", { className: "zt-note", style: { marginTop: 4 } }, jr.final.why),
                      )
                    : null,
                )
              : null,
          ),
          h(
            "div",
            { className: "zt-card" },
            h("div", { className: "zt-card-title" }, "数据管理"),
            h(
              "div",
              { className: "zt-tools" },
              h("button", { type: "button", className: "zt-btn", onClick: exportEvents }, "导出全部事件 JSON"),
              clr
                ? h("button", { type: "button", className: "zt-btn zt-btn-danger", onClick: clearEvents }, "确认清空（不可撤销）")
                : h("button", { type: "button", className: "zt-btn zt-btn-danger", onClick: function () { setClr(true); } }, "清空事件日志"),
            ),
            h("div", { className: "zt-note", style: { marginTop: 6 } }, "清空前会自动归档为 events.clear-<时间戳>.jsonl。"),
          ),
        );
      }

      return h(
        "div",
        { className: "zt-panel" },
        header,
        tabbar,
        content,
        status ? h("div", { className: "zt-status" }, status) : null,
      );
    }

    /** 设置页常规分组里的快捷开关（自绘 label，写路径走自己的 /config）。 */
    // ------------------------------------------------------------------ 装配

    // styles 是 Builtin（用 require("styles") 取），不是可注入 Service；
    // 声明它会导致 Cordis 一直等待一个不存在的依赖 → "waiting for activation"。
    var inject = ["slots"];

    function apply(ctx) {
      installCss(ctx);

      try {
        ctx.inject(["slots"], function () {
          try {
            ctx.slots.inject("settings.section", function () {
              return ctx.slots.register(
                {
                  name: "settings.section",
                  id: "zh-thinking",
                  order: 120,
                  label: function () {
                    return "中文思考";
                  },
                },
                Panel,
              );
            });
          } catch (error) {
            warn("settings 注册失败: " + (error?.message ?? error));
          }
        });
      } catch (error) {
        warn("slots 注入失败: " + (error?.message ?? error));
      }

      try {
        var boot = function () {
          try {
            startAutoExpand();
          } catch (error) {
            warn("autoExpand 启动失败: " + (error?.message ?? error));
          }
        };
        if (document.readyState === "loading") {
          document.addEventListener("DOMContentLoaded", boot, { once: true });
        } else {
          boot();
        }
      } catch (error) {
        warn("autoExpand 初始化失败: " + (error?.message ?? error));
      }
    }

    exports.apply = apply;
    exports.inject = inject;
    // 供测试与离线校准使用（不参与运行时装配）。
    exports.looksLikeReasoningHeader = looksLikeReasoningHeader;

    return module.exports;
  },
});
