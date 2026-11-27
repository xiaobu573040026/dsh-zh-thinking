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

    // ------------------------------------------------------------------ 面板

    function fmtPercent(value) {
      if (typeof value !== "number" || !Number.isFinite(value)) return "—";
      return Math.round(value * 1000) / 10 + "%";
    }

    function Row(props) {
      return h(
        "div",
        {
          style: {
            display: "flex",
            alignItems: "baseline",
            justifyContent: "space-between",
            gap: 12,
            padding: "6px 0",
            borderBottom: "1px solid rgba(127,127,127,0.18)",
          },
        },
        h("span", { style: { opacity: 0.75, fontSize: 13 } }, props.label),
        h("span", { style: { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 13 } }, props.value),
      );
    }

    function Stat(value, label) {
      return h(
        "div",
        { style: { display: "flex", flexDirection: "column", gap: 2, minWidth: 96 } },
        h("span", { style: { fontSize: 22, fontWeight: 600, lineHeight: 1.1 } }, value),
        h("span", { style: { fontSize: 12, opacity: 0.7 } }, label),
      );
    }

    /** 24 小时分布：柱高 = 调用量，颜色 = 该小时最终中文率。 */
    function HourStrip(hourly) {
      var rows = Array.isArray(hourly) ? hourly : [];
      var max = 1;
      for (var i = 0; i < rows.length; i += 1) max = Math.max(max, Number(rows[i].calls) || 0);
      return h(
        "div",
        {
          style: {
            display: "flex",
            alignItems: "flex-end",
            gap: 2,
            height: 34,
            marginTop: 4,
          },
        },
        rows.map(function (cell) {
          var callsOfHour = Number(cell.calls) || 0;
          var rate = Number(cell.rate) || 0;
          var color =
            callsOfHour === 0
              ? "rgba(127,127,127,0.18)"
              : rate >= 0.999
                ? "#3aa675"
                : rate >= 0.5
                  ? "#c9a227"
                  : "#c0504d";
          return h("div", {
            key: "h" + cell.hour,
            title:
              String(cell.hour) +
              " 时：" +
              callsOfHour +
              " 次调用，中文 " +
              (Number(cell.cjk) || 0) +
              " 次",
            style: {
              flex: 1,
              height: Math.round(3 + (callsOfHour / max) * 30) + "px",
              background: color,
              borderRadius: 2,
            },
          });
        }),
      );
    }

    function Toggle(props) {
      return h(
        "label",
        {
          style: {
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "6px 0",
            cursor: "pointer",
            fontSize: 13,
          },
        },
        h("input", {
          type: "checkbox",
          checked: props.checked === true,
          onChange: function (event) {
            props.onChange(event.target.checked);
          },
        }),
        h("span", null, props.label),
        props.hint ? h("span", { style: { opacity: 0.55, fontSize: 12 } }, props.hint) : null,
      );
    }

    function Panel() {
      var dataHook = React.useState(null);
      var data = dataHook[0];
      var setData = dataHook[1];
      var statusHook = React.useState("");
      var status = statusHook[0];
      var setStatus = statusHook[1];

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
              setStatus("读取不到统计：" + (error && error.message ? error.message : error));
            });
        }
        load();
        var timer = window.setInterval(load, 5000);
        return function () {
          alive = false;
          window.clearInterval(timer);
        };
      }, []);

      function save(patch) {
        post("/config", patch)
          .then(function (payload) {
            var next = payload && payload.config ? payload.config : {};
            store().config = next;
            setData(function (prev) {
              return prev ? { ...prev, config: next } : prev;
            });
            setStatus("已保存");
            window.setTimeout(function () {
              setStatus("");
            }, 1500);
          })
          .catch(function (error) {
            setStatus("保存失败：" + (error && error.message ? error.message : error));
          });
      }


      if (!data) {
        return h(
          "div",
          { style: { padding: 16, fontSize: 13, opacity: 0.7 } },
          status || "正在读取中文思考统计…",
        );
      }

      var stats = data.stats ?? {};
      var config = data.config ?? {};
      var calls = Number(stats.calls ?? 0);
      var retries = Number(stats.retries ?? 0);
      var gaveUp = Number(stats.gaveUp ?? 0);
      var discarded = Number(stats.discardedChars ?? 0);
      var openers = Array.isArray(stats.topOpeners) ? stats.topOpeners : [];

      return h(
        "div",
        { style: { display: "flex", flexDirection: "column", gap: 14, padding: "4px 2px 18px" } },
        h(
          "div",
          { style: { display: "flex", gap: 24, flexWrap: "wrap" } },
          Stat(String(retries + gaveUp), "拦下的英文思考"),
          Stat(fmtPercent(stats.firstSentenceChineseRate), "首句即中文"),
          Stat(fmtPercent(stats.finalChineseRate), "最终中文率"),
          Stat(String(Math.round(discarded / 100) / 10) + "k", "丢弃字符"),
        ),
        h(
          "div",
          { style: { fontSize: 12, opacity: 0.65 } },
          "共 " +
            calls +
            " 次带思考的调用；首句英文 " +
            (calls - Number(stats.firstOk ?? 0)) +
            " 次，其中重采样后转中文 " +
            Number(stats.okAfterRetry ?? 0) +
            " 次，两次都英文 " +
            gaveUp +
            " 次。状态目录 " +
            String(data.stateDir ?? "") +
            "，版本 " +
            String(data.version ?? "?"),
        ),

        h("div", { style: { fontSize: 13, fontWeight: 600, marginTop: 4 } }, "自动展开思考"),
        Toggle({
          label: "把每条 reasoning 自动展开",
          hint: "DOM 级实现，点开宿主自己的折叠头",
          checked: config.autoExpand !== false,
          onChange: function (value) {
            save({ autoExpand: value });
            if (value) {
              setTimeout(function () {
                scan(config.expandMode === "live" ? "live" : "all");
              }, 300);
            }
          },
        }),
        h(
          "div",
          { style: { display: "flex", gap: 8, alignItems: "center", padding: "2px 0 6px", fontSize: 13 } },
          h("span", { style: { opacity: 0.75 } }, "展开范围"),
          h(
            "select",
            {
              value: config.expandMode === "live" ? "live" : "all",
              onChange: function (event) {
                save({ expandMode: event.target.value });
              },
              style: { fontSize: 13, padding: "2px 6px" },
            },
            h("option", { value: "all" }, "全部（历史 + 实时）"),
            h("option", { value: "live" }, "仅最新一条"),
          ),
        ),

        h("div", { style: { fontSize: 13, fontWeight: 600, marginTop: 4 } }, "强制闸门"),
        Toggle({
          label: "开启 llm/stream 强制校验",
          hint: "保存后下一次模型调用即生效（无需重启）",
          checked: config.gate !== false,
          onChange: function (value) {
            save({ gate: value });
            setStatus(value ? "已开启，下一次调用开始校验" : "已关闭，退化为纯提示词");
          },
        }),

        h("div", { style: { fontSize: 13, fontWeight: 600, marginTop: 4 } }, "24 小时分布"),
        h(
          "div",
          { style: { fontSize: 12, opacity: 0.65 } },
          "柱高 = 调用量，颜色 = 该小时最终中文率（绿 100% / 黄 50%+ / 红更低）",
        ),
        HourStrip(stats.hourly),

        h("div", { style: { fontSize: 13, fontWeight: 600, marginTop: 4 } }, "被丢弃的英文开场（Top）"),
        openers.length === 0
          ? h("div", { style: { fontSize: 12, opacity: 0.6 } }, "还没有被丢弃的样本——说明模型一直很听话。")
          : h(
              "div",
              { style: { display: "flex", flexDirection: "column", gap: 2 } },
              openers.map(function (item) {
                return h(Row, {
                  key: item.opener,
                  label: "“" + item.opener + " …”",
                  value: "×" + item.count,
                });
              }),
            ),
        status ? h("div", { style: { fontSize: 12, opacity: 0.7 } }, status) : null,
      );
    }

    // ------------------------------------------------------------------ 装配

    var inject = ["slots"];

    function apply(ctx) {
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
            warn("settings.section 注册失败: " + (error?.message ?? error));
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
