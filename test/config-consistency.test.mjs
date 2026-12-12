/**
 * 配置一致性：bundle patch 不得重复声明 DEFAULTS 里已有的键（除非值完全相同）。
 *
 * 为什么需要这条测试（2026-12-12 实测事故）：
 *   cordis.patch.yml 里写了 probeChars: 64，而合并顺序是
 *   DEFAULTS < patch < <stateDir>/config.json —— 于是 v0.9.0 把 DEFAULTS 的
 *   probeChars 改成 256 之后，运行时依旧是 64（重启后 apply 事件里 cfg.probeChars=64），
 *   真实语料误杀率仍是 4.55% 而不是标定出来的 0.40%，且这件事**只能靠查运行时事件发现**。
 *
 * 外部先例：dsh-plugin-health / dsh-plugin-diagnose 都有 config drift 检查；
 * 80 个同类插件里没有一家把「默认值有几处」当作可测事实 —— 这里补上。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL, fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const { DEFAULTS } = await import(pathToFileURL(path.join(root, "lib", "index.js")).href);

/** 只解析 patch 里 `config:` 段的标量键值（够用即可，不引入 YAML 依赖 —— 本包零依赖）。 */
function parsePatchConfig(text) {
  const out = {};
  let inConfig = false;
  let configIndent = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\t/g, "  ");
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const head = /^(\s*)config:\s*$/.exec(line);
    if (head) {
      inConfig = true;
      configIndent = head[1].length;
      continue;
    }
    if (!inConfig) continue;
    const indent = /^(\s*)/.exec(line)[1].length;
    if (indent <= configIndent) {
      inConfig = false;
      continue;
    }
    const kv = /^\s*([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    out[kv[1]] = parseScalar(kv[2]);
  }
  return out;
}

function parseScalar(text) {
  const value = text.replace(/\s+#.*$/, "").trim();
  if (value === "") return null;
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "[]") return [];
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  if (value.startsWith("[") && value.endsWith("]")) {
    return value
      .slice(1, -1)
      .split(",")
      .map((item) => parseScalar(item))
      .filter((item) => item !== null);
  }
  return value.replace(/^["']|["']$/g, "");
}

const patchText = fs.readFileSync(path.join(root, "cordis.patch.yml"), "utf8");
const patchConfig = parsePatchConfig(patchText);

test("解析器真的读到了 patch 配置（防止测试永远空过）", () => {
  assert.ok(
    Object.keys(patchConfig).length >= 1,
    "cordis.patch.yml 的 config 段一个键都没解析出来 —— 要么文件结构变了，要么解析器坏了",
  );
  assert.equal(patchConfig.enabled, true, "patch 至少要声明 enabled: true（安装意图）");
});

test("patch 里每个键都必须是 DEFAULTS 里存在的键（防拼错/防幽灵配置）", () => {
  const unknown = Object.keys(patchConfig).filter((key) => !(key in DEFAULTS));
  assert.deepEqual(unknown, [], `patch 里出现 DEFAULTS 没有的键：${unknown.join(", ")}`);
});

test("patch 不得用不同的值覆盖 DEFAULTS（防默认值漂移）", () => {
  const drift = [];
  for (const [key, value] of Object.entries(patchConfig)) {
    if (!(key in DEFAULTS)) continue;
    const expected = DEFAULTS[key];
    const same =
      Array.isArray(expected) && Array.isArray(value)
        ? expected.length === value.length && expected.every((item, i) => item === value[i])
        : expected === value;
    if (!same) drift.push(`${key}: patch=${JSON.stringify(value)} 而 DEFAULTS=${JSON.stringify(expected)}`);
  }
  assert.deepEqual(
    drift,
    [],
    `patch 覆盖了 DEFAULTS 的值，新默认值不会生效：\n  ${drift.join("\n  ")}\n` +
      "要改默认值改 lib/index.js 的 DEFAULTS；要改本机行为写 <stateDir>/config.json。",
  );
});
