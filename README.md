# dsh-context-manager · dsh-上下文管理器

[![GitHub release (latest by date)](https://img.shields.io/github/v/release/yvaine2007/dsh-context-manager)](https://github.com/yvaine2007/dsh-context-manager/releases)

DeepSeek Harness 插件:上下文一体管理 —— 自动压缩阈值控制 + 大型工具输出卸载到本地检索索引。

Unified context management for DeepSeek Harness: auto-compaction ratio control plus large tool-output offloading into a local SQLite retrieval index.

## 功能 / Features

- **自动压缩控制 / Auto-compaction control**:面板滑杆调压缩阈值(20%–80%),即时生效并持久化到 `~/.dsh/compact-control.json`(与 dsh-compact-threshold 共用,可共存);「立即压缩」手动触发;显示当前模型、用量/窗口/触发线、彩色进度条。
- **上下文卸载 / Context offloading**:超过阈值的工具输出全文存入按项目分库的 SQLite(FTS5),模型视图只留摘要与检索指针;`ctx_search` / `ctx_resume` 取回,零信息损失,会话日志始终无损。
- **胶囊状态 / Pill**:输入栏左侧胶囊显示已存字节、压缩比例、用量/窗口与绿/红触发状态点。

![面板](docs/assets/ui-panel.png)

兼容性:开发/测试于 DSH 0.3.0-rc.2 桌面版,`engines` 放宽为 `>=0.3.0-rc.2` 以兼容未来升级;详见 [docs/DETAIL.md](docs/DETAIL.md) 的「兼容性与升级」。

## 安装 / Install

桌面版与 WEB 版通用(纯 JS + Node 22+ 内置 SQLite,无平台依赖)。三种源任选:

1. **插件页「添加插件」对话框**(推荐):npm 包名填 `dsh-context-control`,或 GitHub 仓库地址 `yvaine2007/dsh-context-manager`,或本地目录路径。
2. **终端命令**(PowerShell,与对话框等效;GitHub 源把版本值换成 `github:yvaine2007/dsh-context-manager`):

```powershell
$p = "$env:USERPROFILE\.dsh\profiles\desktop\package.json"
$j = Get-Content $p -Raw | ConvertFrom-Json
$j.dependencies | Add-Member -NotePropertyName 'dsh-context-control' -NotePropertyValue 'latest' -Force
if ($j.dsh.profile.bundles -notcontains 'dsh-context-control') { $j.dsh.profile.bundles += 'dsh-context-control' }
$j | ConvertTo-Json -Depth 20 | Set-Content $p -Encoding utf8
```

3. **手动**:在 profile 的 `package.json` 的 `dependencies` 加 `"dsh-context-control": "latest"`(或 `link:/path/to/dsh-context-manager`),并把 `"dsh-context-control"` 加进 `dsh.profile.bundles` 数组。

安装后完全退出并重启 DeepSeek Harness(注册表重建);WEB 版在其服务端 profile 上同样操作。

## 配置 / Config

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 是否卸载大输出 |
| `replaceTriggerBytes` | `4096` | 超过该字节的工具结果被替换为摘要块 |
| `replaceReturnBytes` | `2048` | 摘要内联字节上限 |
| `resumeCapBytes` | `8192` | ctx_resume 单次上限 |
| `chunkTargetBytes` | `1024` | 分块目标字节 |
| `excludeTools` | `["skill"]` | 不拦截的工具 |
| `dataDir` | `~/.dsh-context-manager` | 数据目录(自动兼容旧 `~/.dsh-context-saver`) |

运行时改动(开关/阈值/压缩比例)持久化于 `dataDir/overrides.json`,不写 profile。

详见 [docs/DETAIL.md](docs/DETAIL.md)。

## License

MIT