# 发布规范（RELEASE）

> 这份文档写给"下一个人"，也写给下一个 AI 会话。**照做即可，不要临场发挥。**

## 一、版本号规则

遵循 [SemVer](https://semver.org/lang/zh-CN/)：

| 变更性质 | 例子 | 版本变化 |
|---|---|---|
| 破坏性变更（配置项删除/改语义、事件字段改名、宿主 API 不兼容） | 删掉 `expandMode` 的 `live` 取值 | `0.4.x → 0.5.0`（0.x 阶段用 minor 表示破坏） |
| 新功能 | 新增 `smart` 展开模式 | `0.4.1 → 0.5.0` |
| 修复 / 文档 / 内部重构（对外行为不变） | 修误伤判定、补 README | `0.4.1 → 0.4.2` |

**硬规则**

1. 一次发布 = 一个版本 = 一个 `vX.Y.Z` tag，**已推送的 tag 永不移动**。
2. 版本号只由 `scripts/release.mjs` 改写，不手改 `package.json`。
3. `CHANGELOG.md` 必须有对应小节；没写就不要发版。

## 二、发布前检查（30 秒）

```powershell
cd <仓库根>
node --test                 # 必须全绿
node --check lib\index.js   # 至少覆盖改过的入口
git status --short          # 不许有未提交的临时文件（.state/ probe.jsonl 别进仓库）
```

再确认三件事：

- [ ] `README.md` 的「适配范围」表是否还准（宿主版本一变就要更新）
- [ ] `cordis.patch.yml` 里新增的配置键是否都有注释与默认值
- [ ] `.state/`、`releases/*.zip`、`node_modules/`、`vendor/` 没被 `git add`

## 三、一键发布

```powershell
# 常用：修 bug 发补丁版
node scripts/release.mjs --bump patch --notes "修复 24 小时分布图在空数据时高度为 0"

# 新功能发 minor
node scripts/release.mjs --bump minor --notes "新增 smart 展开模式"

# 先看会做什么，不落地
node scripts/release.mjs --bump patch --notes "..." --dry-run

# 只本地提交与打包，不联网
node scripts/release.mjs --bump patch --notes "..." --no-push
```

脚本固定顺序（**不要改顺序**）：

```
校验 → bump package.json → 写入 CHANGELOG → 打包 releases/<name>-v<ver>.zip
     → git commit "chore(release): v<ver>" → git tag -a v<ver>
     → push main + tag（HTTP/1.1，最多 5 次重试）
     → GitHub Release + 上传 zip 资产
     → 快照分支 release/<ver>
```

产物：

| 产物 | 位置 |
|---|---|
| 安装包 | GitHub Release 的 `dsh-zh-thinking-v<ver>.zip` 资产 |
| 本地压缩包 | `releases/dsh-zh-thinking-v<ver>.zip`（**不入库**，见 `.gitignore`） |
| 版本快照分支 | `release/<ver>`（只读，方便以后对着某版排查） |
| 变更记录 | `CHANGELOG.md` 里 `## [<ver>] — YYYY-MM-DD` |

## 四、手动兜底（脚本跑不通时）

```powershell
# 1. 改版本号与 CHANGELOG
# 2. 打包
tar -a -c -f releases\dsh-zh-thinking-v0.4.0.zip --exclude=.git --exclude=node_modules `
    --exclude=.state --exclude=releases -C .. dsh-zh-thinking
# 3. 提交与打标
git add -A; git commit -m "chore(release): v0.4.0"; git tag -a v0.4.0 -m "v0.4.0"
# 4. 推送（SSL 抖动时多试几次，这是本机已知现象）
git -c http.version=HTTP/1.1 push origin HEAD:main v0.4.0
# 5. 网页上 New release → 选 tag → 标题 → 粘贴 CHANGELOG 该节 → 上传 zip
```

## 五、已知故障与处置

| 现象 | 原因 | 处置 |
|---|---|---|
| `OpenSSL SSL_read: unexpected eof` / `schannel: server closed abruptly` | 本机到 GitHub 的 TLS 偶发中断 | 重跑脚本；它自带 5 次重试 + HTTP/1.1。判据：出现 `[new branch]`/`-> main` 即成功 |
| `tag already exists` | 版本号重复 | 换 `--bump patch` 再发；**绝不** `git tag -f` 覆盖已发布的 tag |
| Release 创建成功但资产业 0 字节 | 上传时 `Content-Length` 与实际不符 | 删掉该 release，重跑脚本 |
| 发布后安装不上 | `engines.dsh` 与宿主不符 | 看 `README.md`「适配范围」，必要时放宽 `engines.dsh` 并发新版本 |
| 中文 description 变成 `?` | 用 `Invoke-RestMethod` 传中文时按 GBK 编码 | 一律走 `node` + `JSON.stringify`（UTF-8 字节），见 `work/refs/ANCHORS.md` 的 A-DSH07 |

## 六、发布之后

1. `gh`/API 复核：`GET /repos/<owner>/dsh-zh-thinking/releases/latest` 的 `assets` 长度 ≥ 1。
2. 匿名复核 README：`curl https://raw.githubusercontent.com/<owner>/dsh-zh-thinking/main/package.json`，比对 `version`。
3. 在 `CHANGELOG.md` 顶部把 `## [Unreleased]` 里的对应条目删掉（已进正式小节的不该重复）。
4. 如果这次动了对外契约（配置键、事件字段、HTTP 路由），同步改 `docs/DETAIL.md` 与 README 的表格。
