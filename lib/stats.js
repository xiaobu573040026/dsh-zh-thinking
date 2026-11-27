/**
 * 事件聚合：把 <.state>/events.jsonl 变成一份可读的统计。
 *
 * 纯函数、零依赖——宿主侧的 `/zh-thinking/api/stats` 路由和 `bin/report.mjs`
 * 命令行共用这一份逻辑，避免两边算出不同的数字。
 */

const CALL_KINDS = new Set([
  "ok",
  "ok-after-retry",
  "gave-up",
  "no-reasoning",
  "inconclusive",
  "exhausted",
  "error",
]);

/** 从一段被丢弃的样本里取"英文开场词"，用于 Top 榜（这是本插件最好玩的一栏）。 */
export function openerOf(sample) {
  if (typeof sample !== "string") return "";
  const cleaned = sample
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[A-Za-z]:\\\S*/g, " ")
    .replace(/\b0x[0-9a-fA-F]+\b/g, " ");
  const words = cleaned.match(/[A-Za-z][A-Za-z'-]*/g);
  if (!words || words.length === 0) return "";
  return words.slice(0, 2).join(" ").toLowerCase();
}

function emptyBucket() {
  return { calls: 0, cjk: 0, latin: 0, discarded: 0 };
}

/** 事件时间戳：新版写 `t`（ISO），老版/测试可能写 `at` 或 `ts`。 */
function timestampOf(event) {
  const numeric = Number(event?.at ?? event?.ts ?? 0);
  if (Number.isFinite(numeric) && numeric > 0) return numeric;
  if (typeof event?.t === "string") {
    const parsed = Date.parse(event.t);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

/**
 * @param {Array<Record<string, any>>} events 已解析的事件行
 * @param {{ now?: number }} [options]
 */
export function summarize(events, options = {}) {
  const list = Array.isArray(events) ? events.filter((e) => e && typeof e === "object") : [];
  const byKind = Object.create(null);
  const openers = new Map();
  const hourly = Array.from({ length: 24 }, emptyBucket);

  let calls = 0;
  let firstOk = 0;
  let okAfterRetry = 0;
  let gaveUp = 0;
  let discardedChars = 0;
  let retries = 0;
  let lastSeen = 0;
  let versions = new Set();

  for (const event of list) {
    const kind = String(event.kind ?? "");
    byKind[kind] = (byKind[kind] ?? 0) + 1;
    if (typeof event.version === "string" && event.version) versions.add(event.version);

    const at = timestampOf(event);
    if (Number.isFinite(at) && at > lastSeen) lastSeen = at;

    // 「英文开场词」榜：retry 与 gave-up 都是被丢弃的尝试，必须在 CALL_KINDS 过滤前统计。
    if (kind === "retry" || kind === "gave-up") {
      const opener = openerOf(event.firstSample);
      if (opener) openers.set(opener, (openers.get(opener) ?? 0) + 1);
    }

    if (kind === "retry") retries += 1;
    if (!CALL_KINDS.has(kind)) continue;

    calls += 1;
    const discarded = Number(event.discarded ?? 0);
    if (Number.isFinite(discarded) && discarded > 0) discardedChars += discarded;
    if (kind === "ok") firstOk += 1;
    if (kind === "ok-after-retry") okAfterRetry += 1;
    if (kind === "gave-up") gaveUp += 1;

    const withReasoning = kind !== "no-reasoning";
    if (withReasoning && Number.isFinite(at)) {
      const hour = new Date(at).getHours();
      const bucket = hourly[hour] ?? emptyBucket();
      bucket.calls += 1;
      bucket.discarded += Number.isFinite(discarded) && discarded > 0 ? discarded : 0;
      if (kind === "ok" || kind === "ok-after-retry") bucket.cjk += 1;
      else if (kind === "gave-up") bucket.latin += 1;
    }
  }

  const withReasoning = calls - (byKind["no-reasoning"] ?? 0);
  const chineseFirst = firstOk;
  const chineseAfterRetry = okAfterRetry;
  const chineseTotal = firstOk + okAfterRetry;

  const topOpeners = [...openers.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 8)
    .map(([opener, count]) => ({ opener, count }));

  return {
    calls,
    withReasoning,
    firstOk: chineseFirst,
    okAfterRetry: chineseAfterRetry,
    gaveUp,
    retries,
    discardedChars,
    firstSentenceChineseRate: withReasoning > 0 ? chineseFirst / withReasoning : null,
    finalChineseRate: withReasoning > 0 ? chineseTotal / withReasoning : null,
    byKind,
    topOpeners,
    hourly: hourly.map((b, hour) => ({ hour, ...b, rate: b.calls > 0 ? b.cjk / b.calls : null })),
    lastSeen: lastSeen || null,
    versions: [...versions],
    totalEvents: list.length,
    now: Number.isFinite(options.now) ? options.now : Date.now(),
  };
}

/** 把 JSONL 文本解析成事件数组；坏行直接跳过（日志永远不该让面板炸掉）。 */
export function parseEvents(text) {
  if (typeof text !== "string" || text === "") return [];
  const out = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object") out.push(parsed);
    } catch {
      // 半行 / 被截断的写入：忽略。
    }
  }
  return out;
}
