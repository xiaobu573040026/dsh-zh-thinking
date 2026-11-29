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
          expanded: new WeakSet(),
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

    function openCandidate(el, mode) {
      var state = store();
      if (state.expanded.has(el)) return false;
      var host = reasoningHostOf(el);
      if (!host) return false;

      var how = "";
      if (el.tagName === "DETAILS") {
        if (el.open !== true) {
          el.open = true;
          how = "details-open";
        }
      } else if (el.getAttribute?.("aria-expanded") === "false") {
        try {
          el.click();
          how = "click";
        } catch (error) {
          warn("click failed: " + (error?.message ?? error));
          return false;
        }
      }
      if (how === "") return false;

      state.expanded.add(el);
      state.expanded.add(host);
      queueProbe({
        how: how,
        mode: mode,
        header: describe(host),
        control: describe(el),
      });
      return true;
    }

    /** 一轮扫描：返回实际展开的个数。 */
    function scan(mode) {
      var state = store();
      var root = document.querySelector("main") ?? document.body;
      if (!root) return 0;

      var candidates;
      try {
        candidates = root.querySelectorAll('[aria-expanded="false"], details:not([open])');
      } catch {
        return 0;
      }

      var targets = [];
      for (var i = 0; i < candidates.length && targets.length < MAX_PER_SCAN; i += 1) {
        var el = candidates[i];
        if (state.expanded.has(el)) continue;
        var host = reasoningHostOf(el);
        if (!host) continue;
        // 嵌套候选去重：折叠头内部可能还有 aria-expanded 元素。
        if (targets.some(function (t) { return t.contains(el); })) continue;
        targets.push(el);
      }

      if (mode === "live" && targets.length > 1) targets = targets.slice(-1);

      var opened = 0;
      for (var k = 0; k < targets.length; k += 1) {
        if (openCandidate(targets[k], mode)) opened += 1;
      }
      return opened;
    }

    /** 首次运行汇报一次"现场勘察"：候选长什么样，供离线校准选择器。 */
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
      post("/probe", { kind: "survey", hits: hits, note: "autoExpand 首次勘察" }).catch(function () {});
    }

    function startAutoExpand() {
      var state = store();
      if (state.started) return;
      state.started = true;

      var run = function () {
        var cfg = state.config ?? {};
        if (cfg.autoExpand === false) return;
        var mode = cfg.expandMode === "live" ? "live" : "all";
        try {
          reportSurvey();
          scan(mode);
        } catch (error) {
          warn("scan failed: " + (error?.message ?? error));
        }
      };

      fetchJson(API + "/config")
        .then(function (payload) {
          state.config = payload?.config ?? {};
          run();
        })
        .catch(function () {
          run(); // 拿不到配置也照常展开：默认值就是"开"。
        });

      if (typeof MutationObserver === "function") {
        var pendingRun = 0;
        state.observer = new MutationObserver(function () {
          if (pendingRun !== 0) return;
          pendingRun = window.setTimeout(function () {
            pendingRun = 0;
            run();
          }, 120);
        });
        state.observer.observe(document.body, { childList: true, subtree: true });
      } else {
        window.setInterval(run, 1000);
      }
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
      ".zt-toggle{display:flex;align-items:center;gap:8px;padding:6px 0;cursor:pointer;font-size:12.5px;}",
      ".zt-hint{opacity:.55;font-size:11px;}",
      ".zt-field{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 0;font-size:12.5px;}",
      ".zt-input{width:86px;padding:3px 6px;font:inherit;font-size:12px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.25));border-radius:6px;background:var(--dsw-alias-bg-base,transparent);color:inherit;}",
      ".zt-select{padding:3px 6px;font:inherit;font-size:12px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.25));border-radius:6px;background:var(--dsw-alias-bg-base,transparent);color:inherit;}",
      ".zt-row{display:flex;align-items:baseline;justify-content:space-between;gap:10px;padding:5px 0;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.14));font-size:12px;}",
      ".zt-mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;}",
      ".zt-list{display:flex;flex-direction:column;}",
      ".zt-event{display:flex;flex-direction:column;gap:3px;padding:7px 0;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.14));font-size:12px;}",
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
      ".zt-status{font-size:11.5px;min-height:16px;opacity:.8;}",
      ".zt-quick{display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:13px;}",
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
      return h(
        "label",
        { className: "zt-toggle" },
        h("input", {
          type: "checkbox",
          checked: props.checked === true,
          onChange: function (event) {
            props.onChange(event.target.checked);
          },
        }),
        h("span", null, props.label),
        props.hint ? h("span", { className: "zt-hint" }, props.hint) : null,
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
              " 次；重采样后转中文 " +
              Number(stats.okAfterRetry ?? 0) +
              " 次；两次都英文 " +
              gaveUp +
              " 次。状态目录 " +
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
                    return h(Row, {
                      key: item.key,
                      label: item.key,
                      value: item.calls + " 次 / " + fmtPercent(item.rate),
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
                if (value) window.setTimeout(function () { scan(config.expandMode === "live" ? "live" : "all"); }, 300);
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
                  value: config.expandMode === "live" ? "live" : "all",
                  onChange: function (event) {
                    save({ expandMode: event.target.value });
                  },
                },
                h("option", { value: "all" }, "全部（历史 + 实时）"),
                h("option", { value: "live" }, "仅最新一条"),
              ),
            ),
          ),
          h(
            Section,
            { title: "判定参数", open: secs.judge, onToggle: function () { toggleSec("judge"); } },
            h(NumberField, {
              label: "探测窗字符数",
              min: 16, max: 4096, value: config.probeChars ?? 64,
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
                      h("span", { className: "zt-mono", style: { opacity: 0.7 } }, when),
                      item.model ? h("span", { style: { opacity: 0.6 } }, " · " + item.model) : null,
                    ),
                    item.firstSample
                      ? h("div", { className: "zt-mono", style: { opacity: 0.82, wordBreak: "break-word" } }, item.firstSample)
                      : null,
                    item.message ? h("div", { style: { opacity: 0.7 } }, item.message) : null,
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
                  h("div", { style: { fontWeight: 600, marginBottom: 4 } }, "判定：" + jr.verdict + " — " + jr.action),
                  h("div", { className: "zt-note" }, "汉字 " + jr.han + " · 英文词 " + jr.words + " · 字母 " + jr.latinLetters + " · 干净字符 " + jr.cleanLength),
                  Array.isArray(jr.reasons)
                    ? h("div", { style: { marginTop: 4 } }, jr.reasons.map(function (r, i) { return h("div", { key: i }, "· " + r); }))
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
    function QuickToggle() {
      var hook = React.useState(false);
      var on = hook[0];
      var setOn = hook[1];
      React.useEffect(function () {
        fetchJson(API + "/config")
          .then(function (payload) {
            setOn((payload?.config?.gate) !== false);
          })
          .catch(function () {});
      }, []);
      return h(
        "div",
        { className: "zt-quick" },
        h("span", null, "中文思考闸门"),
        h("input", {
          type: "checkbox",
          checked: on,
          onChange: function (event) {
            var value = event.target.checked;
            setOn(value);
            post("/config", { gate: value }).catch(function () {});
          },
        }),
      );
    }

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
            // v0.5.0：常规设置里加一行快捷开关，不用进二级页面。
            ctx.slots.inject("settings.general.item", function () {
              return ctx.slots.register(
                { name: "settings.general.item", id: "zh-thinking-quick", order: 33 },
                QuickToggle,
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
