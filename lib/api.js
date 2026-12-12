/**
 * 宿主侧的只读/轻写 API：给客户端面板（设置页）和 DOM 探针用。
 *
 * 路由都挂在 `/zh-thinking/api/*` 下，仅接受本机页面发起的请求
 * （Origin 校验），并且只写 `.state/` 目录里的两个文件。
 */

import fs from "node:fs";
import path from "node:path";
import { parseEvents, summarize } from "./stats.js";
import { classify, explain, fullStats } from "./judge.js";

const PREFIX = "/zh-thinking/api";
const MAX_BODY = 64 * 1024;
const CONFIG_KEYS = new Set([
  "autoExpand",
  "gate",
  "prompt",
  "probeChars",
  "minHan",
  "maxAttempts",
  "log",
  "skipPurposes",
  "expandMode",
  "breaker",
  "cooldownMs", "keepDroppedSample", "fullScan", "cjkRatio", "scanKeep",
  "command",
]);

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/** 只放行本机页面：跨站请求（含 Origin 不匹配）一律 403。 */
function sameOrigin(req) {
  const origin = req.headers?.origin;
  if (typeof origin !== "string" || origin === "") return true; // 同源 GET / curl
  try {
    const url = new URL(origin);
    const host = String(req.headers?.host ?? "");
    return url.host === host || (url.hostname === "127.0.0.1" && host.startsWith("127.0.0.1"));
  } catch {
    return false;
  }
}

function makeStateReader(stateDir) {
  const eventsFile = path.join(stateDir, "events.jsonl");
  let cache = { key: "", events: [] };

  return function readEvents() {
    let stat;
    try {
      stat = fs.statSync(eventsFile);
    } catch {
      cache = { key: "", events: [] };
      return cache.events;
    }
    const key = `${stat.mtimeMs}:${stat.size}`;
    if (cache.key === key) return cache.events;
    let text = "";
    try {
      text = fs.readFileSync(eventsFile, "utf8");
    } catch {
      return cache.events;
    }
    cache = { key, events: parseEvents(text) };
    return cache.events;
  };
}

const PROBE_MAX_BYTES = 2 * 1024 * 1024;

function appendProbe(stateDir, record) {
  const file = path.join(stateDir, "probe.jsonl");
  // 客户端每次命中都会上报，长期跑要防止单文件无限长。
  try {
    if (fs.statSync(file).size > PROBE_MAX_BYTES) fs.renameSync(file, `${file}.1`);
  } catch {
    // 首次运行没有文件，正常。
  }
  const line = `${JSON.stringify({ at: Date.now(), ...record })}\n`;
  fs.appendFileSync(file, line, "utf8");
}

function readConfigFile(stateDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(stateDir, "config.json"), "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeConfigFile(stateDir, patch) {
  const file = path.join(stateDir, "config.json");
  const current = readConfigFile(stateDir);
  const next = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (!CONFIG_KEYS.has(key)) continue;
    next[key] = value;
  }
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  return next;
}

/**
 * 挂载 API。返回 disposer 列表。
 * @param {{ register: Function }} webServer
 * @param {{ stateDir: string, version?: string, log?: (msg: string) => void }} options
 */
export function mountApi(webServer, options) {
  const stateDir = options.stateDir;
  const version = options.version ?? "0.0.0";
  const readEvents = makeStateReader(stateDir);
  const disposers = [];

  /**
   * "现在真正生效的配置"：由宿主半注入 getConfig（= 合并 DEFAULTS + patch + config.json）。
   * 面板必须看到这个，否则页面显示的开关和实际闸门行为会对不上。
   */
  const currentConfig = () => {
    if (typeof options.getConfig === "function") {
      try {
        const live = options.getConfig();
        if (live && typeof live === "object") return live;
      } catch {
        // 宿主半算配置失败时退回文件视图。
      }
    }
    return readConfigFile(stateDir);
  };

  const mount = (suffix, handler) => {
    const dispose = webServer.register({
      kind: "exact",
      path: `${PREFIX}${suffix}`,
      handler: async (req, res) => {
        try {
          if (!sameOrigin(req)) {
            sendJson(res, 403, { ok: false, error: "cross-origin" });
            return;
          }
          await handler(req, res);
        } catch (error) {
          sendJson(res, 500, { ok: false, error: String(error?.message ?? error) });
        }
      },
    });
    if (typeof dispose === "function") disposers.push(dispose);
  };

  mount("/stats", async (req, res) => {
    if (req.method !== "GET") {
      sendJson(res, 405, { ok: false, error: "method-not-allowed" });
      return;
    }
    const events = readEvents();
    const runtime = typeof options.getRuntime === "function" ? options.getRuntime() : null;
    sendJson(res, 200, {
      ok: true,
      version,
      stateDir,
      config: currentConfig(),
      runtime,
      stats: summarize(events),
    });
  });

  // v0.5.0：健康检查 —— 面板用它显示"插件在线/离线"，不依赖 stats 的全文解析。
  mount("/health", async (req, res) => {
    if (req.method !== "GET") {
      sendJson(res, 405, { ok: false, error: "method-not-allowed" });
      return;
    }
    sendJson(res, 200, {
      ok: true,
      version,
      name: "dsh-zh-thinking",
      stateDir,
      runtime: typeof options.getRuntime === "function" ? options.getRuntime() : null,
      config: { enabled: currentConfig().enabled !== false, gate: currentConfig().gate !== false },
    });
  });

  // v0.5.0：判定测试 —— 输入一段思考文本，返回 verdict + 解释，供面板工具用。
  mount("/judge", async (req, res) => {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "method-not-allowed" });
      return;
    }
    let payload;
    try {
      payload = JSON.parse((await readBody(req)) || "{}");
    } catch {
      sendJson(res, 400, { ok: false, error: "bad-json" });
      return;
    }
    const text = typeof payload?.text === "string" ? payload.text.slice(0, 4096) : "";
    const cfg = currentConfig();
    // v0.9.0：cjkRatio 必须一起传 —— explain 的文案要能指出"占比不足"这个真实原因，
    // 否则面板会把 han>=minHan 的块解释成「汉字不足」，用户照着调 minHan 却不生效。
    const opts = { minHan: cfg.minHan, probeChars: cfg.probeChars, cjkRatio: cfg.cjkRatio };
    // v0.8.3：判定测试同时给出「开头判定」与「全文终审」两个结论。
    // 终审判据（汉字护栏 + 双占比门槛）是 v0.8.2 修误杀的核心，面板上必须能自查，
    // 否则用户遇到"中文思考被丢弃"时无从判断是判据问题还是模型问题。
    const final = fullStats(text, cfg);
    sendJson(res, 200, {
      ok: true,
      verdict: classify(text, opts),
      ...explain(text, opts),
      final,
    });
  });

  // v0.5.0：导出全部事件为 JSON 下载（本地备份/分析）。
  mount("/export", async (req, res) => {
    if (req.method !== "GET") {
      sendJson(res, 405, { ok: false, error: "method-not-allowed" });
      return;
    }
    const events = readEvents();
    const payload = JSON.stringify(
      { exportedAt: new Date().toISOString(), version, count: events.length, events },
      null,
      2,
    );
    res.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="zh-thinking-events-${Date.now()}.json"`,
      "cache-control": "no-store",
      "content-length": Buffer.byteLength(payload),
    });
    res.end(payload);
  });

  // v0.5.0：清空事件日志 —— 先把 events.jsonl 归档为 .clear-<ts>.jsonl，再写空文件。
  // 这是不可逆操作（虽然留了归档），面板要用二次确认。
  mount("/clear", async (req, res) => {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "method-not-allowed" });
      return;
    }
    let payload;
    try {
      payload = JSON.parse((await readBody(req)) || "{}");
    } catch {
      payload = {};
    }
    if (payload?.confirm !== true) {
      sendJson(res, 400, { ok: false, error: "confirmation-required" });
      return;
    }
    try {
      const file = path.join(stateDir, "events.jsonl");
      let archived = null;
      if (fs.existsSync(file)) {
        const stat = fs.statSync(file);
        if (stat.size > 0) {
          archived = path.join(stateDir, `events.clear-${Date.now()}.jsonl`);
          fs.renameSync(file, archived);
        }
      }
      fs.mkdirSync(stateDir, { recursive: true });
      fs.writeFileSync(file, "", "utf8");
      sendJson(res, 200, { ok: true, archived: archived ? path.basename(archived) : null });
    } catch (error) {
      sendJson(res, 500, { ok: false, error: String(error?.message ?? error) });
    }
  });

  mount("/events", async (req, res) => {
    if (req.method !== "GET") {
      sendJson(res, 405, { ok: false, error: "method-not-allowed" });
      return;
    }
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const limit = Math.max(1, Math.min(200, Number(url.searchParams.get("limit") ?? 30) || 30));
    const events = readEvents();
    sendJson(res, 200, { ok: true, total: events.length, events: events.slice(-limit) });
  });

  mount("/config", async (req, res) => {
    if (req.method === "GET") {
      sendJson(res, 200, { ok: true, config: currentConfig(), version });
      return;
    }
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "method-not-allowed" });
      return;
    }
    const body = await readBody(req);
    let patch;
    try {
      patch = JSON.parse(body || "{}");
    } catch {
      sendJson(res, 400, { ok: false, error: "bad-json" });
      return;
    }
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      sendJson(res, 400, { ok: false, error: "bad-patch" });
      return;
    }
    try {
      writeConfigFile(stateDir, patch);
      sendJson(res, 200, { ok: true, config: currentConfig() });
    } catch (error) {
      sendJson(res, 500, { ok: false, error: String(error?.message ?? error) });
    }
  });

  mount("/probe", async (req, res) => {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "method-not-allowed" });
      return;
    }
    const body = await readBody(req);
    let payload;
    try {
      payload = JSON.parse(body || "{}");
    } catch {
      sendJson(res, 400, { ok: false, error: "bad-json" });
      return;
    }
    try {
      appendProbe(stateDir, {
        kind: String(payload?.kind ?? "unknown"),
        hits: Array.isArray(payload?.hits) ? payload.hits.slice(0, 40) : [],
        note: typeof payload?.note === "string" ? payload.note.slice(0, 400) : "",
      });
      sendJson(res, 200, { ok: true });
    } catch (error) {
      sendJson(res, 500, { ok: false, error: String(error?.message ?? error) });
    }
  });

  return () => {
    for (const dispose of disposers) {
      try {
        dispose();
      } catch {
        // 卸载期的异常不该阻止其它路由清理。
      }
    }
  };
}

export { PREFIX };
