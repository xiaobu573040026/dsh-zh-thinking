# Changelog

遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号用 [SemVer](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### Planned
- 面板里看被丢弃样本的原文（需先解决隐私取舍）
- `expandMode: smart`（只展开判过语言/被重采样的思考）
- 按 provider/model 分组统计
- 日语/韩语判定

## [0.3.0] — 2026-11-28

### Added
- **面板热生效**：监听器常驻，闸门由配置控制；每秒最多重读一次 `<stateDir>/config.json`，改 `gate` / 判据参数**下一次调用即生效**，不必重启宿主。
- **成本熔断**：`breaker`(默认 3) 次连续 `gave-up` 后进入 `cooldownMs`(默认 10 分钟) 冷却，冷却期内不再丢弃重采样；一次 `ok` 即清零。
- **24 小时分布图**：柱高=调用量，颜色=那一小时的最终中文率（绿 100% / 黄 ≥50% / 红更低）。
- `apply` 事件记录环境探测结果（`DSH_HOME` / `DSH_PROFILE` / `DSH_PROFILE_DIR` 是否存在）与 `pkgRoot`，便于诊断状态目录。
- `probe.jsonl` 2MB 自动轮转。
- 测试增至 39 个（新增熔断、配置优先级、客户端结构/判定回归）。

### Changed
- 配置优先级反转：`DEFAULTS < cordis.patch.yml < <stateDir>/config.json`，面板开关不再被 patch 默认值按回去。
- `stateDir` 默认固定为包目录 `.state`（`link:` 安装时即项目目录）；不再按 profile 环境变量猜目录 —— 宿主主进程实测不提供这些变量。
- `bin/report.mjs` 复用 `lib/stats.js`，支持 `--dir` / `--last N` / `--hours`。

### Fixed
- 自动展开误伤会话标题 / 分组标题：判定从"包含关键词"改为**前缀锚定**（`^(深度思考|思考过程|思考|思维|推理|thought|reasoning|thinking)`）。
- `stats.js` 中 `retry` / `gave-up` 不计入"英文开场 Top 榜"的问题（`CALL_KINDS` 过滤早于 opener 统计）。

## [0.2.0] — 2026-11-28

### Added
- **客户端半**（`lib/client.js`）：自动展开思考 + 设置页「中文思考」面板。
- **HTTP API**（`lib/api.js`）：`/zh-thinking/api/{stats,events,config,probe}`，带 `sameOrigin` 检查。
- **统计聚合**（`lib/stats.js`）：中文率、Top 开场词、小时分布。
- **命令行报告**（`bin/report.mjs`）。
- 首次在真实宿主上跑通：`apply` / `ok` / `retry` → `ok-after-retry`。

### Fixed
- `Panel` 不再使用 `React.useCallback`（宿主 client Builtin 只承诺 `createElement/useState/useEffect`）。

## [0.1.0] — 2026-11-28

### Added
- **`llm/stream` 闸门**：扣住 reasoning 开头、判语言、判英文则 `iter.return()` 丢弃整次 + 浅拷贝 options 重采样；`AsyncLocalStorage` + re-entry 标记双重防重入。
- **语言判定**（`lib/judge.js`）：剥代码块/路径/URL 后按汉字数与英文词数判定，`minHan` / `probeChars` 可调。
- **系统提示词小节**（order 10250）：便宜的第一道闸门。
- **事件日志**：`events.jsonl` + `makeSink`，失败静默不影响调用。
- 17 个测试。
