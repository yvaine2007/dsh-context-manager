# dsh-context-manager · dsh-上下文管理器

[![GitHub release (latest by date)](https://img.shields.io/github/v/release/yvaine2007/dsh-context-manager)](https://github.com/yvaine2007/dsh-context-manager/releases)

DeepSeek Harness 插件:上下文一体管理 —— 自动压缩阈值控制 + 大型工具输出卸载到本地检索索引。

Unified context management for DeepSeek Harness: auto-compaction ratio control plus large tool-output offloading into a local SQLite retrieval index.

## 功能 / Features

- **自动压缩控制 / Auto-compaction control**:面板滑杆调压缩阈值(20%–80%),即时生效并持久化到 `~/.dsh/compact-control.json`;「立即压缩」手动触发;显示当前模型、用量/窗口/触发线、彩色进度条。
- **上下文卸载 / Context offloading**:超过阈值的工具输出全文存入按项目分库的 SQLite(FTS5,中文单字+二元组索引),模型视图只留摘要与检索指针;`ctx_search`(相关度+时效混合排序,中文友好)/ `ctx_resume` / `ctx_stats` 取回与统计,零信息损失,会话日志始终无损。
- **跨会话交接 / Session handoff**:`ctx_handoff` 把当前任务的总结写进按项目固定的 HANDOFF 文件(旧版本自动带时间戳存档);换新会话窗口时说「读一下 handoff」即可无缝衔接,交接内容同时入检索索引。0.3.0 起还可在面板点「生成交接」,由模型自动总结当前会话生成同款交接文档(总结模型可另选,默认跟随会话模型)。
- **胶囊状态 / Pill**:输入栏左侧胶囊显示已存字节、压缩比例、用量/窗口与绿/红触发状态点。

![面板](docs/assets/ui-panel.png)

兼容性:开发/测试于 DSH 0.3.0-rc.2 桌面版,`engines` 放宽为 `>=0.3.0-rc.2` 以兼容未来升级;详见 [docs/DETAIL.md](docs/DETAIL.md) 的「兼容性与升级」。

## 大输出摘存:它解决什么问题 / Why offloading matters

**一句话版**:压缩解决「上下文满了怎么办」,摘存解决「上下文本来就不该这么快满」——它让大工具输出**根本不进模型上下文**,改存本地数据库,需要时精确取回,零信息损失。

### 问题场景

模型每次调用工具,**完整输出**都会进入上下文:`web_fetch` 抓一个网页可能几十 KB,`read` 读一个大文件、搜索返回几千行结果都是常态。这些内容大多是「一次性材料」——模型通常只用其中一两段。可一旦进了上下文:

- 它会**占着 token 直到下一次压缩**,哪怕后面再也不会被引用;
- 上下文很快填满 → **压缩被更早、更频繁地触发** → 压缩是有损概括,细节被压掉;
- token 费用上涨,响应变慢。

### 与压缩的区别

| | 自动压缩 | 大输出摘存 |
| --- | --- | --- |
| 作用对象 | 整段会话历史 | 单条大工具输出 |
| 时机 | 事后(用量到触发线才压) | 事前(产生时就拦截) |
| 信息 | 有损(概括改写) | 无损(全文入库,随时取回) |

打个比方:压缩是「行李箱塞满了,把旧衣服挤一挤」;摘存是「大箱子干脆别搬进房间——存进仓库(本地 SQLite),房间里只留一张提货单(检索指针),要用再去取」。

### 工作流程(全自动,无需操作)

1. 工具结果超过 `replaceTriggerBytes`(默认 4KB)→ 按行对齐分块,全文存入按项目分库的 SQLite(`~/.dsh-context-manager`,FTS5 索引);
2. 按当前调用意图检索最相关的块,只内联预算以内(默认 ≤2KB)的部分——模型看到的是摘要 + 「已存 N 块,可用 ctx_search 检索」的指针;
3. **会话原始记录始终不改**,索引只是派生缓存,删了索引也不丢原文;
4. 需要细节时:`ctx_search` 搜索(中文友好,相关度+时效排序)→ 拿到序号 → `ctx_resume(seq)` 取回完整块。库按项目分,同一项目**换会话也能搜到**之前存的内容。

### 量化例子

抓取一个 50KB 的网页:

- **不摘存**:约 50KB 全文进上下文,吃掉窗口的一大块;
- **摘存**:约 2KB 摘要进上下文(几百 token),其余 48KB 在本地库里,随时可精确取回。

收益:有效上下文窗口变长、压缩推迟、同样窗口能干更多轮活;而且不是「扔掉」信息,是「换个地方存」。

### 边界

- 不超过阈值的输出不受影响;`excludeTools` 里的工具不拦截;
- 不想用可在配置里设 `enabled: false`(压缩接管功能不受影响)。

> **English summary**: Auto-compaction shrinks the whole conversation after it grows too large (lossy). Offloading works one layer earlier: oversized tool results never fully enter the model's context — they are chunked into a per-project local SQLite (FTS5) index, the model only sees a compact summary plus retrieval pointers, and exact chunks can be pulled back on demand via `ctx_search` / `ctx_resume`. Lossless, and searchable across sessions of the same project.

## 面板参数说明 / Panel guide

面板「节省统计」区的四个数字,都是**跨所有项目汇总**(即 `~/.dsh-context-manager` 下全部项目库的累计,不只是当前会话):

| 参数 | 通俗含义 |
| --- | --- |
| **已存字节** | 迄今被「摘存」的工具输出**原始总大小**——也就是替模型挡在上下文之外的内容总量。这个数字越大,省下的 token 越多。 |
| **替换次数** | 发生过多少次摘存:每有一条工具结果超过阈值、被换成「摘要+检索指针」,就计 1 次。 |
| **分块数** | 被摘存的全部分解成了多少个块。全文按行切成块(默认目标约 1KB/块),检索(`ctx_search`/`ctx_resume`)以块为单位,所以取回时只拿需要的那一段,不用整篇拖回来。 |
| **替换阈值** | 判断标准(滑杆,512 B – 64 KB,默认 4 KB):工具结果**超过**它才摘存,不超过就原样放行。调低 = 更激进(省得更多,但摘要变多、模型偶尔要取回);调高 = 更保守。 |

**三个数字怎么关联**:已存字节 ÷ 替换次数 ≈ 平均每次摘存取出的量;已存字节 ÷ 分块数 ≈ 平均每块大小。例:面板显示「已存 1.2 MB / 92 次 / 1510 块」,即平均每次替换省下约 13 KB,全文被切成 1510 块待取。

**阈值怎么调**:一般不用动。经常抓网页/读大文件、想多省 token → 调低到 2 KB;觉得模型频繁说「已存 N 块」要去取回、打断节奏 → 调高到 8–16 KB。改完即时生效,持久化在 `dataDir/overrides.json`。

> **English summary**: The four panel stats aggregate offloading across all project databases: **stored bytes** = total original size kept out of the context; **replacements** = how many tool results were offloaded; **chunks** = how many retrievable pieces the stored text was split into; **threshold** = the size above which a tool result gets offloaded (slider, 512 B–64 KB, default 4 KB).

## 跨会话交接 / Session handoff

一个对话窗口里的任务信息,常常需要带到下一个窗口继续(换窗口、开新话题、上下文被压缩之后)。`ctx_handoff` 提供一套「交接文件」机制:

- **写交接**(旧窗口):对模型说「把当前任务总结写成交接 handoff」。模型调用 `ctx_handoff(mode=write)`,把任务目标、已完成事项、关键决定、待办、关键路径写成结构化总结,存到该项目固定的 `~/.dsh-context-manager/<项目>/HANDOFF.md`。
- **读交接**(新窗口):说「读一下本项目的 handoff」。模型调用 `ctx_handoff(mode=read)` 取回全文,立即知道之前进行到哪一步。
- **追加**:`mode=append` 在现有交接后面加一段带时间戳的新记录(适合多轮接力,每人补自己这段)。
- **版本存档**:每次 `write` 覆盖前,旧版本自动挪到 `handoff/history/<时间戳>.md`(最多保留 50 份),可随时回溯「上周交接了什么」。
- **可检索**:交接内容同时写入 FTS 索引,`ctx_search` 能搜到历史交接。

### 一键生成(0.3.0+)

不想让模型手写?面板「上下文交接」小节点**生成交接**:Host 直读当前会话的模型视角历史,压成对话转录,交给模型按固定五节格式(任务目标 / 已完成 / 关键决定 / 待办与下一步 / 关键路径与环境)总结,直接写入 HANDOFF.md。

- **总结模型可配置**:下拉框可选 DSH 里已配置的任意模型做总结,默认「跟随当前会话」;选择持久化在 `overrides.json`,重启不丢。
- **增量更新**:已有 HANDOFF.md 时会作为「先前状态」喂给模型——仍有效的信息保留、已完成的待办移入「已完成」,其余按最新进展更新;覆盖前旧版本照样存档进 `history/`。
- **安全阀**:会话忙时拒绝(提示等待本轮结束);历史过长做头尾截断(转录上限默认 128 KB,可用 `handoffMaxInputBytes` 调);总结请求 5 分钟超时。
- 生成结果与 `ctx_handoff` 手写的文件同位置同格式,同样入 FTS 索引,新窗口用 `ctx_handoff(mode=read)` 照旧读取。

文件就是普通 Markdown,你可以直接打开看、手动改。按项目隔离,不同项目互不干扰。

## 安装 / Install

桌面版与 WEB 版通用(纯 JS + Node 22+ 内置 SQLite,无平台依赖)。三种源任选:

1. **插件页「添加插件」对话框**(推荐):npm 包名填 `dsh-context-control`,或 GitHub 仓库地址 `yvaine2007/dsh-context-manager`,或本地目录路径。
2. **终端命令**(需 `dsh` CLI;桌面版 profile 名为 `desktop`,WEB 版为 `web`):

```sh
dsh plugin --profile desktop add dsh-context-control
```

GitHub 源也可传克隆后的本地路径:`dsh plugin --profile desktop add /path/to/dsh-context-manager`。

3. **手动**(无 CLI 时):在 profile 的 `package.json` 的 `dependencies` 加 `"dsh-context-control": "latest"`(或 `link:/path/to/dsh-context-manager`),并把 `"dsh-context-control"` 加进 `dsh.profile.bundles` 数组。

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
| `handoffMaxInputBytes` | `131072` | 一键生成交接时喂给模型的会话转录字节上限(超出做头尾截断) |

运行时改动(开关/阈值/压缩比例/交接总结模型)持久化于 `dataDir/overrides.json`,不写 profile。

详见 [docs/DETAIL.md](docs/DETAIL.md)。

## License

MIT
