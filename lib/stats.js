/**
 * 事件聚合：把 <.state>/events.jsonl 变成一份可读的统计。
 *
 * 纯函数、零依赖——宿主侧的 `/zh-thinking/api/stats` 路由和 `bin/report.mjs`
 * 命令行共用这一份逻辑，避免两边算出不同的数字。
 *
 * v0.5.0 扩展：
 *   - emptyReasoning：模型返回空思考块（inconclusive 且 verdicts 全 done/空样本）
 *   - daily[7]：按本地日期的 7 日趋势
 *   - byModel：按 provider/model 分组的中文率
 *   - recent：最近的重采样/熔断/成功样本，供面板"最近事件"显示
 *   - configSnapshots：最近的 apply 事件里配置快照（面板可看历史配置）
 */

const CALL_KINDS = new Set([
  "ok",
  "ok-after-retry",
  "gave-up",
  "no-reasoning",
  "inconclusive",
  "empty-reasoning",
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

function emptyDay() {
  return { calls: 0, cjk: 0, latin: 0, empty: 0, rate: null };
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

/** 本地日期 key（YYYY-MM-DD），用本地时区而非 UTC，和面板"今天"一致。 */
function dayKey(at) {
  const d = new Date(at);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * v0.5.0：识别"空思考块"——sawReasoning 走到了 inconclusive 分支，
 * 但 verdicts 全 done 且样本为空（实测 workbuddy/cn:deepseek-v4.1-flash 大量出现）。
 * 这不代表英文漏网，而是模型确实返回了空 reasoning 块。
 */
function isEmptyReasoning(event) {
  // v0.5.0 新事件：显式 kind。
  if (event?.kind === "empty-reasoning") return true;
  // 兼容旧日志：inconclusive 且 verdicts 全 done/release 且样本为空。
  if (event?.kind !== "inconclusive") return false;
  const verdicts = Array.isArray(event.verdicts) ? event.verdicts : [];
  if (verdicts.length === 0) return false;
  const allDone = verdicts.every((v) => v?.verdict === "done" || v?.verdict === "release");
  const noSample = typeof event.firstSample !== "string" || event.firstSample.trim() === "";
  return allDone && noSample;
}

/**
 * v0.8.2：按模型分桶的唯一构造点。
 * 之前有两处 `models.set(...)` 字面量，v0.8.1 只给其中一处加了 `fullRetries`，
 * 另一处（CALL_KINDS 首次建桶）缺字段 ⇒ 之后 `+= 1` 得 `NaN`，JSON 里变 `null`。
 * 任何新字段只改这里，别再复制字面量。
 */
function emptyModelBucket(provider, model) {
  return {
    provider,
    model,
    calls: 0,
    cjk: 0,
    latin: 0,
    empty: 0,
    discarded: 0,
    retries: 0,
    retryOk: 0,
    fullRetries: 0,
  };
}

/**
 * @param {Array<Record<string, any>>} events 已解析的事件行
 * @param {{ now?: number }} [options]
 */
export function summarize(events, options = {}) {
  const list = Array.isArray(events) ? events.filter((e) => e && typeof e === "object") : [];
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const byKind = Object.create(null);
  const openers = new Map();
  const hourly = Array.from({ length: 24 }, emptyBucket);
  const models = new Map(); // key = "provider/model"
  const days = new Map(); // key = YYYY-MM-DD
  const recent = [];
  const configSnapshots = [];

  let calls = 0;
  let firstOk = 0;
  let okAfterRetry = 0;
  let gaveUp = 0;
  let emptyReasoning = 0;
  let discardedChars = 0;
  let retries = 0;
  let fullRetries = 0; // v0.8.1：全文终审拦截次数（v0.8.0 误写成未声明的容器变量，会让 /stats 直接 500）
  // v0.10.0：观察模式与原因码统计。
  // dryRuns = 判定为英文但被 dryRun 放行的次数；wouldDiscardChars = 它们本该丢弃的字符总量。
  // 这两个数与 retries/gaveUp **完全独立**，因为 dryRun 期间真实的丢弃与重采样都是 0。
  let dryRuns = 0;
  let wouldDiscardChars = 0;
  const byWhyCode = Object.create(null);
  let lastSeen = 0;
  const versions = new Set();

  for (const event of list) {
    const kind = String(event.kind ?? "");
    byKind[kind] = (byKind[kind] ?? 0) + 1;
    if (typeof event.version === "string" && event.version) versions.add(event.version);

    const at = timestampOf(event);
    if (Number.isFinite(at) && at > lastSeen) lastSeen = at;

    // v0.10.0：原因码聚合。head 阶段（head-*）与全文阶段（其余）在同一张表里，
    // 「这周 retry 里有多少是 english-run 造成的」从此是一次查表，而不是正则匹配中文文案。
    if (typeof event.whyCode === "string" && event.whyCode) {
      byWhyCode[event.whyCode] = (byWhyCode[event.whyCode] ?? 0) + 1;
    }

    // 「英文开场词」榜：retry / gave-up / dry-run 都是「本该丢弃」的尝试，
    // 必须在 CALL_KINDS 过滤前统计（dry-run 在观察模式下是唯一能看到它的一栏）。
    if (kind === "retry" || kind === "gave-up" || kind === "dry-run") {
      const opener = openerOf(event.firstSample);
      if (opener) openers.set(opener, (openers.get(opener) ?? 0) + 1);
    }

    // v0.10.0 观察模式：判定照跑、什么都不丢。单独记账，绝不并入 retry/gave-up。
    if (kind === "dry-run") {
      dryRuns += 1;
      const would = Number(event.wouldDiscard ?? 0);
      if (Number.isFinite(would) && would > 0) wouldDiscardChars += would;
    }

    if (kind === "retry") {
      retries += 1;
      if (event.stage === "full") fullRetries += 1; // v0.8.0 全文终审：开头中文、正文英文主导
      // v0.7.3：按模型统计重采样次数（bucket 会随后续 CALL_KINDS 事件补全，
      // retry 后必然有一个结局事件，所以这里 ensure 的 bucket 不会悬空）。
      {
        const provider = String(event.provider ?? "unknown");
        const modelName = String(event.model ?? "unknown");
        const modelKey = `${provider}/${modelName}`;
        if (!models.has(modelKey)) {
          models.set(modelKey, emptyModelBucket(provider, modelName)); // v0.8.2：唯一构造点
        }
        models.get(modelKey).retries += 1;
        if (event.stage === "full") {
          const bucket = models.get(modelKey);
          // v0.8.2：即使桶是旧路径建的（缺字段 ⇒ 已是 NaN），也先归零再累加，计数不丢。
          if (!Number.isFinite(bucket.fullRetries)) bucket.fullRetries = 0;
          bucket.fullRetries += 1;
        }
      }
      // retry 不在 CALL_KINDS 里（不算一次调用）。v0.7.1 起事件里的 discarded 是本次增量；
      // 旧日志（≤0.7.0）gave-up/ok-after-retry 记的是累计快照，会轻微多计，量级可忽略。
      const retryDiscarded = Number(event.discarded ?? 0);
      if (Number.isFinite(retryDiscarded) && retryDiscarded > 0) discardedChars += retryDiscarded;
    }

    // 最近事件：重采样 / 熔断 / 重采样后成功 / 空思考 / 冷却，保留最近 30 条。
    // v0.10.0：aborted = 用户/宿主在判死前取消了请求。它不同于 gave-up（模型顽固），
    // 必须能在面板「事件」里单独看见，否则取消与顽固在同一个桶里分不开。
    if (["retry", "gave-up", "aborted", "ok-after-retry", "cooldown", "inconclusive", "error"].includes(kind)) {
      recent.push({
        kind,
        at: at || null,
        t: typeof event.t === "string" ? event.t : null,
        provider: String(event.provider ?? ""),
        model: String(event.model ?? ""),
        discarded: Number(event.discarded ?? 0) || 0,
        firstSample: typeof event.firstSample === "string" ? event.firstSample.slice(0, 140) : "",
        verdicts: Array.isArray(event.verdicts) ? event.verdicts.slice(-4) : [],
        message: typeof event.message === "string" ? event.message.slice(0, 200) : "",
        droppedSample: typeof event.droppedSample === "string" ? event.droppedSample.slice(0, 4096) : "",
        stage: event.stage === "full" ? "full" : "head", // v0.8.0 // v0.7.4
        // v0.8.4：终审诊断透传。v0.8.2 起 index.js 会在 full 拦截事件上写 fullWhy
        // （汉字数/汉字占比/纯英文句字符占比/行占比/切句数），但 recent 以前把它丢了，
        // 面板于是只能看到"被判死"却看不到"凭什么判死"——诊断字段不落到 UI 等于没记。
        fullWhy:
          event.fullWhy && typeof event.fullWhy === "object"
            ? {
                verdict: String(event.fullWhy.verdict ?? ""),
                han: Number(event.fullWhy.han ?? 0) || 0,
                hanRatio: Number(event.fullWhy.hanRatio ?? 0) || 0,
                englishShare: Number(event.fullWhy.englishShare ?? 0) || 0,
                englishLineShare: Number(event.fullWhy.englishLineShare ?? 0) || 0,
                englishLines: Number(event.fullWhy.englishLines ?? 0) || 0,
                lines: Number(event.fullWhy.lines ?? 0) || 0,
                latinLetters: Number(event.fullWhy.latinLetters ?? 0) || 0,
                cleanLength: Number(event.fullWhy.cleanLength ?? 0) || 0,
                why: typeof event.fullWhy.why === "string" ? event.fullWhy.why.slice(0, 300) : "",
              }
            : null,
      });
    }

    // 配置快照：apply 事件记录每次启动的 cfg，保留最近 10 个。
    if (kind === "apply" && event.cfg && typeof event.cfg === "object") {
      configSnapshots.push({
        at: at || null,
        version: typeof event.version === "string" ? event.version : "",
        cfg: event.cfg,
      });
    }

    if (!CALL_KINDS.has(kind)) continue;

    const isEmpty = isEmptyReasoning(event);
    if (isEmpty) emptyReasoning += 1;

    calls += 1;
    const discarded = Number(event.discarded ?? 0);
    if (Number.isFinite(discarded) && discarded > 0) discardedChars += discarded;
    if (kind === "ok") firstOk += 1;
    if (kind === "ok-after-retry") okAfterRetry += 1;
    if (kind === "gave-up") gaveUp += 1;

    const withReasoning = kind !== "no-reasoning";
    const provider = String(event.provider ?? "unknown");
    const modelName = String(event.model ?? "unknown");
    const modelKey = `${provider}/${modelName}`;
    if (!models.has(modelKey)) {
      models.set(modelKey, emptyModelBucket(provider, modelName)); // v0.8.2：唯一构造点
    }
    const modelBucket = models.get(modelKey);
    modelBucket.calls += 1;
    modelBucket.discarded += Number.isFinite(discarded) && discarded > 0 ? discarded : 0;
    if (kind === "ok" || kind === "ok-after-retry") modelBucket.cjk += 1;
    else if (kind === "gave-up") modelBucket.latin += 1;
    if (kind === "ok-after-retry") modelBucket.retryOk += 1;
    if (isEmpty) modelBucket.empty += 1;

    if (withReasoning && Number.isFinite(at)) {
      const hour = new Date(at).getHours();
      const bucket = hourly[hour] ?? emptyBucket();
      bucket.calls += 1;
      bucket.discarded += Number.isFinite(discarded) && discarded > 0 ? discarded : 0;
      if (kind === "ok" || kind === "ok-after-retry") bucket.cjk += 1;
      else if (kind === "gave-up") bucket.latin += 1;

      const key = dayKey(at);
      if (!days.has(key)) days.set(key, emptyDay());
      const day = days.get(key);
      day.calls += 1;
      if (kind === "ok" || kind === "ok-after-retry") day.cjk += 1;
      else if (kind === "gave-up") day.latin += 1;
      if (isEmpty) day.empty += 1;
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

  const byModel = [...models.entries()]
    .map(([key, b]) => ({
      key,
      ...b,
      // v0.8.2：历史桶可能缺字段（旧路径/旧日志），统一归一到 0，避免 NaN/null 漏进面板。
      fullRetries: Number.isFinite(b.fullRetries) ? b.fullRetries : 0,
      rate: b.calls > 0 ? b.cjk / b.calls : null,
      emptyRate: b.calls > 0 ? b.empty / b.calls : null, // v0.7.3
      retryRate: b.retries > 0 ? b.retryOk / b.retries : null, // v0.7.3 重采样成功率
    }))
    .sort((a, b) => b.calls - a.calls || String(a.key).localeCompare(String(b.key)));

  // 7 天趋势：从今天往前 7 天（本地时区），缺的日子补 0。
  const daily = [];
  const base = new Date(now);
  base.setHours(0, 0, 0, 0);
  for (let back = 6; back >= 0; back -= 1) {
    const d = new Date(base);
    d.setDate(d.getDate() - back);
    const key = dayKey(d.getTime());
    const bucket = days.get(key) ?? emptyDay();
    daily.push({
      date: key,
      ...bucket,
      rate: bucket.calls > 0 ? bucket.cjk / bucket.calls : null,
    });
  }

  return {
    calls,
    withReasoning,
    firstOk: chineseFirst,
    okAfterRetry: chineseAfterRetry,
    gaveUp,
    retries,
    fullRetries,
    emptyReasoning,
    discardedChars,
    // v0.10.0：观察模式（dryRun）的计数。dryRuns=0 说明没开观察模式，不是出错。
    dryRuns,
    wouldDiscardChars,
    dryRunRate: calls > 0 ? (dryRuns > 0 ? dryRuns / (calls + dryRuns) : 0) : null,
    // v0.10.0：按原因码分组（head-* 与全文阶段混排），面板/CLI 用它回答「谁在误杀」。
    byWhyCode,
    // v0.7.0：token 估算（中文≈1字/tok、英文≈4字符/tok，混合取 0.75）——仅供面板参考，非精确值。
    discardedTokensEst: Math.round(discardedChars * 0.75),
    // v0.7.0：重试成功率 = 重采样后转中文 / 触发重采样。null = 还没有重采样发生。
    retrySuccessRate: retries > 0 ? okAfterRetry / retries : null,
    firstSentenceChineseRate: withReasoning > 0 ? chineseFirst / withReasoning : null,
    finalChineseRate: withReasoning > 0 ? chineseTotal / withReasoning : null,
    byKind,
    topOpeners,
    hourly: hourly.map((b, hour) => ({ hour, ...b, rate: b.calls > 0 ? b.cjk / b.calls : null })),
    daily,
    byModel,
    recent: recent.slice(-30).reverse(),
    configSnapshots: configSnapshots.slice(-10).reverse(),
    lastSeen: lastSeen || null,
    versions: [...versions],
    totalEvents: list.length,
    now,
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
