#!/usr/bin/env node
/**
 * 一键发布脚本（dsh-zh-thinking）
 *
 *   node scripts/release.mjs --bump minor --notes "新增 XX"
 *   node scripts/release.mjs --version 0.4.2 --notes "修复 YY"
 *   node scripts/release.mjs --bump patch --notes "..." --dry-run
 *   node scripts/release.mjs --bump patch --notes "..." --no-push      # 只做本地提交与打包
 *
 * 固定顺序（不要改）：
 *   1. 校验    node --test（若有 test/）+ node --check 全部入口
 *   2. bump    package.json 的 version
 *   3. 记账    CHANGELOG.md 把 [Unreleased] 之下插入本次版本小节
 *   3.5 同步    scripts/sync-docs.mjs 把版本号/测试数同步到 README badge 与 docs
 *   4. 打包    releases/<name>-v<version>.zip（排除 .git/node_modules/vendor/.state/releases）
 *   5. 提交    chore(release): v<version>
 *   6. 打标    git tag -a v<version>
 *   7. 推送    main + tag（HTTP/1.1 + 最多 5 次重试，见 A-077）
 *   8. 发布    GitHub Release + 上传 zip 资产
 *   9. 快照    release/<version> 分支（只推不覆盖已有 tag 的内容）
 *
 * 凭据：复用 git 的 credential manager（GCM）。
 * 脚本从 ${...} 处读 token 只为调用 GitHub REST API，绝不打印、不落盘。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkgPath = path.join(ROOT, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));

const argv = process.argv.slice(2);
const opt = (name, fallback = null) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? (argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : true) : fallback;
};
const flag = (name) => argv.includes(`--${name}`);

const dryRun = flag("dry-run");
const skipPush = flag("no-push");
const bump = opt("bump");
const explicit = opt("version");
const notes = String(opt("notes", "例行发布") || "例行发布");

function semverParts(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v);
  if (!m) throw new Error(`package.json 里的 version 不合法：${v}`);
  return m.slice(1).map(Number);
}
function nextVersion() {
  if (explicit && explicit !== true) return String(explicit).replace(/^v/, "");
  const [major, minor, patch] = semverParts(pkg.version);
  if (!bump || bump === true) throw new Error("必须给 --bump patch|minor|major 或 --version x.y.z");
  if (bump === "major") return `${major + 1}.0.0`;
  if (bump === "minor") return `${major}.${minor + 1}.0`;
  if (bump === "patch") return `${major}.${minor}.${patch + 1}`;
  throw new Error(`未知的 --bump 值：${bump}`);
}

const version = nextVersion();
const tag = `v${version}`;
const zipName = `${pkg.name}-${tag}.zip`;
const zipPath = path.join(ROOT, "releases", zipName);
const today = new Date().toISOString().slice(0, 10);

const log = (...a) => console.log("•", ...a);

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...opts,
  });
}

// 同步睡眠：重试之间不要用顶层 await（本脚本是 ESM，但 execFileSync 的 -e 里没有顶层 await）
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// ── 1. 校验 ────────────────────────────────────────────────────────────────
let testPass = null; // 发布后同步到 README badge 与 docs
if (fs.existsSync(path.join(ROOT, "test"))) {
  log("跑测试 node --test");
  try {
    const out = run(process.execPath, ["--test"]);
    console.log(out.split(/\r?\n/).filter(Boolean).slice(-6).join("\n"));
    const passMatch = out.match(/^.{0,3}pass (\d+)$/m);
    if (passMatch) testPass = passMatch[1];
  } catch (e) {
    console.log(String(e.stdout || "").split(/\r?\n/).filter(Boolean).slice(-12).join("\n"));
    throw new Error("测试未全绿，已中止发布");
  }
}
const entries = ["lib/index.js", "lib/judge.js", "lib/api.js", "lib/stats.js", "lib/client.js", "bin/report.mjs"].filter((p) =>
  fs.existsSync(path.join(ROOT, p)),
);
for (const entry of entries) run(process.execPath, ["--check", entry]);
log(`语法检查通过：${entries.length} 个入口`);

// ── 2. bump ───────────────────────────────────────────────────────────────
if (dryRun) {
  console.log(JSON.stringify({ stage: "dry-run", name: pkg.name, from: pkg.version, version, tag, zip: zipPath, notes }, null, 2));
  process.exit(0);
}
pkg.version = version;
fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
log(`version → ${version}`);

// ── 2.5 文档同步 ───────────────────────────────────────────────────────────
// 版本号与测试数是人工发版最容易漏的两处（漏了等于介绍页在说谎），交给脚本改。
const syncDocs = path.join(ROOT, "scripts", "sync-docs.mjs");
if (fs.existsSync(syncDocs)) {
  try {
    const out = run(process.execPath, [syncDocs, version, ...(testPass ? [testPass] : [])]);
    if (out.trim()) console.log(out.trim());
  } catch (e) {
    console.log(`文档同步失败（不阻塞发布）：${e.message}`);
  }
}

// ── 3. CHANGELOG ──────────────────────────────────────────────────────────
const changelogPath = path.join(ROOT, "CHANGELOG.md");
let changelog = fs.existsSync(changelogPath) ? fs.readFileSync(changelogPath, "utf8") : "# Changelog\n";
const section = `## [${version}] — ${today}\n\n- ${notes}\n`;
if (!changelog.includes(`## [${version}]`)) {
  if (changelog.includes("## [Unreleased]")) {
    // 插到 Unreleased 小节（其后的第一处 "## ["）之前
    const idx = changelog.indexOf("## [Unreleased]");
    const afterUnreleased = changelog.indexOf("\n## [", idx + 5);
    const at = afterUnreleased === -1 ? changelog.length : afterUnreleased + 1;
    changelog = `${changelog.slice(0, at)}${section}\n${changelog.slice(at)}`;
  } else {
    changelog = changelog.replace(/\n*$/, "\n\n") + section;
  }
  fs.writeFileSync(changelogPath, changelog, "utf8");
  log("CHANGELOG 已插入本次小节");
}

// ── 4. 打包 ───────────────────────────────────────────────────────────────
// v0.7.3 修复：显式用 Windows 自带 bsdtar（System32）。bash_session 等 MSYS 环境
// 会把 GNU tar 放进 PATH，GNU tar 把 "C:\..." 的 "C:" 当远程主机名 → "Cannot connect to C:"。
fs.mkdirSync(path.dirname(zipPath), { recursive: true });
if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
const tarExe = process.platform === "win32"
  ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
  : "tar";
run(tarExe, [
  "-a", "-c", "-f", zipPath,
  "--exclude=.git", "--exclude=node_modules", "--exclude=vendor",
  "--exclude=.state", "--exclude=releases", "--exclude=*.zip",
  "-C", path.dirname(ROOT), path.basename(ROOT),
]);
const zipBytes = fs.statSync(zipPath).size;
log(`打包 ${zipName}（${(zipBytes / 1024).toFixed(1)} KB）`);

// ── 5/6. 提交与打标 ───────────────────────────────────────────────────────
// 身份：优先 git config（仓库级会覆盖全局），其次环境变量，最后 bot 占位。
const ident = (() => {
  const read = (key, fallback) => {
    try {
      const v = run("git", ["config", "--get", key]).trim();
      return v || fallback;
    } catch {
      return fallback;
    }
  };
  return {
    name: process.env.GIT_AUTHOR_NAME || read("user.name", "release-bot"),
    email: process.env.GIT_AUTHOR_EMAIL || read("user.email", "release-bot@users.noreply.github.com"),
  };
})();
const identityArgs = ["-c", `user.name=${ident.name}`, "-c", `user.email=${ident.email}`];

run("git", ["add", "-A"]);
if (run("git", ["status", "--porcelain"]).trim()) {
  run("git", [...identityArgs, "commit", "-m", `chore(release): ${tag}`]);
  log(`已提交 ${tag}（author: ${ident.name}）`);
} else {
  log("工作区干净，跳过提交");
}

const tagExists = (() => {
  try {
    return run("git", ["rev-parse", "-q", "--verify", `refs/tags/${tag}`]).trim().length > 0;
  } catch {
    return false;
  }
})();
if (tagExists) {
  log(`tag ${tag} 已存在，跳过打标（已发布的 tag 不移动）`);
} else {
  run("git", [...identityArgs, "tag", "-a", tag, "-m", `${pkg.name} ${tag}`]);
  log(`已打标 ${tag}`);
}

// 凭据优先级（A-085/A-DSH17/A-DSH19）：GH_TOKEN > work/tools/.secrets/token.json（设备码）> GCM。
// 本机 GCM 的 github.com 条目会静默丢失，push 报 "could not read Username"，所以必须有显式 token 兜底。
function deviceToken() {
  // 从 ROOT 向上逐级查找 tools/.secrets/token.json（不同脚本 ROOT 深度不同）。
  let dir = ROOT;
  for (let i = 0; i < 6; i += 1) {
    const p = path.join(dir, "tools", ".secrets", "token.json");
    try {
      const j = JSON.parse(fs.readFileSync(p, "utf8"));
      if (j.token || j.access_token) return j.token || j.access_token;
    } catch { /* 继续向上找 */ }
    dir = path.dirname(dir);
  }
  return "";
}
const pushToken = process.env.GH_TOKEN || deviceToken();
// 一次性凭据 helper：token 只经环境变量传入，不写进 .git/config 或 remote URL。
const credArgs = pushToken
  ? ["-c", 'credential.helper=!f(){ echo username=x-access-token; echo password="$GH_TOKEN"; };f']
  : [];
const pushEnv = pushToken ? { ...process.env, GH_TOKEN: pushToken } : process.env;

// ── 7. 推送（HTTP/1.1 + 重试） ────────────────────────────────────────────
if (!skipPush) {
  const pushArgs = [...credArgs, "-c", "http.version=HTTP/1.1", "-c", "http.postBuffer=524288000", "-c", "http.sslBackend=schannel", "push", "origin", "HEAD:main", tag];
  let pushed = false;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      run("git", pushArgs, { stdio: ["ignore", "pipe", "inherit"], env: pushEnv });
      pushed = true;
      break;
    } catch (e) {
      console.log(`  push 第 ${attempt} 次失败：${String(e.stderr || e.message).split("\n")[0]}`);
      if (attempt < 5) sleepSync(attempt * 3000);
    }
  }
  if (!pushed) throw new Error("push 连续 5 次失败，看 A-077（网络抖动，稍后重跑本脚本）");
  log("已推送 main + tag");
}

// ── 8. GitHub Release + 资产 ──────────────────────────────────────────────
function gcmToken() {
  try {
    const out = execFileSync("git", ["credential", "fill"], {
      input: "protocol=https\nhost=github.com\n\n",
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
    });
    const line = out.split(/\r?\n/).find((l) => l.startsWith("password="));
    return line ? line.slice("password=".length).trim() : "";
  } catch {
    return "";
  }
}
const repoUrl = (pkg.repository && (pkg.repository.url || pkg.repository)) || "";
const m = /github\.com[/:]([^/]+)\/([^/.]+)/.exec(repoUrl);

const token = pushToken || (skipPush ? "" : gcmToken());
let releaseUrl = null;
let assetUrl = null;
if (m && token) {
  const [, owner, repo] = m;
  const H = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "release-script", "Content-Type": "application/json; charset=utf-8" };
  const api = `https://api.github.com/repos/${owner}/${repo}`;
  // 幂等（A-DSH17）：重跑时复用已存在的 Release，避免 422。
  const existing = await fetch(`${api}/releases/tags/${tag}`, { headers: H, signal: AbortSignal.timeout(20000) });
  let rel;
  if (existing.ok) {
    rel = await existing.json();
    releaseUrl = rel.html_url;
    log(`Release 已存在，复用：${releaseUrl}`);
  } else {
    const create = await fetch(`${api}/releases`, {
      method: "POST",
      headers: H,
      body: JSON.stringify({ tag_name: tag, target_commitish: "main", name: `${tag} — ${notes}`, body: `- ${notes}\n\n完整变更见 [CHANGELOG.md](https://github.com/${owner}/${repo}/blob/main/CHANGELOG.md)。`, draft: false, prerelease: false }),
      signal: AbortSignal.timeout(20000),
    });
    if (!create.ok) throw new Error(`创建 Release 失败：${create.status} ${await create.text()}`);
    rel = await create.json();
    releaseUrl = rel.html_url;
    log(`Release 已创建：${releaseUrl}`);
  }

  // 删同名旧资产，避免重跑时资产重复。
  const oldAssets = await fetch(`${api}/releases/${rel.id}/assets`, { headers: H, signal: AbortSignal.timeout(20000) });
  if (oldAssets.ok) {
    for (const a of await oldAssets.json()) {
      if (a.name === zipName) {
        await fetch(`${api}/releases/assets/${a.id}`, { method: "DELETE", headers: H, signal: AbortSignal.timeout(20000) });
        log(`已删除同名旧资产 ${a.name}`);
      }
    }
  }

  const upload = await fetch(`https://uploads.github.com/repos/${owner}/${repo}/releases/${rel.id}/assets?name=${encodeURIComponent(zipName)}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "Content-Type": "application/zip", "User-Agent": "release-script", "Content-Length": String(zipBytes) },
    body: fs.readFileSync(zipPath),
    signal: AbortSignal.timeout(120000),
  });
  if (!upload.ok) throw new Error(`上传资产失败：${upload.status} ${await upload.text()}`);
  const asset = await upload.json();
  assetUrl = asset.browser_download_url;
  log(`资产已上传：${assetUrl}`);
} else {
  log("跳过 GitHub Release（没有 token 或仓库地址）");
}

// ── 9. 快照分支 ───────────────────────────────────────────────────────────
try {
  run("git", ["branch", "-f", `release/${version}`, tag]);
  run("git", [...credArgs, "-c", "http.version=HTTP/1.1", "-c", "http.postBuffer=524288000", "-c", "http.sslBackend=schannel", "push", "origin", `release/${version}`], { env: pushEnv });
  log(`快照分支 release/${version} 已推送`);
} catch (e) {
  console.log(`  快照分支推送失败（不影响发布）：${String(e.stderr || e.message).split("\n")[0]}`);
}

console.log(JSON.stringify({ stage: "released", name: pkg.name, version, tag, zip: zipPath, releaseUrl, assetUrl }, null, 2));
