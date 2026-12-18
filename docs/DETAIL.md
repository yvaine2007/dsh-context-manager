# 上下文管理器 · dsh-context-manager

DeepSeek Harness 插件:上下文一体管理 —— 自动压缩阈值控制 + 大型工具输出卸载到本地检索索引。
Unified context management for DeepSeek Harness: auto-compaction ratio control plus large tool-output offloading into a local SQLite retrieval index.

## 界面

![上下文管理器面板](assets/ui-panel.png)

输入栏左侧的「上下文管理」胶囊:显示已存字节、压缩比例、当前用量/窗口,以及绿/红触发状态点(红 = 用量超过触发线)。点击胶囊展开面板:

- **当前模型**:本会话正在使用的模型。
- **自动压缩**:滑杆调压缩阈值(20%–80%),显示当前用量 / 上下文窗口 / 触发线,彩色进度条(未到触发线绿色、超过红色,黄线标触发线位置),「立即压缩」手动触发一次压缩。
- **节省统计**:已存字节 / 替换次数 / 分块数 / 替换阈值滑杆 / 启用开关(各参数通俗解释见 README「面板参数说明」)。
- **上下文交接**(0.3.0+):交接文件状态(大小/存档数)、「总结模型」下拉框(默认跟随当前会话,可选 DSH 已配置的任意模型)、「生成交接」按钮(一键让模型总结当前会话写入 HANDOFF.md)、「查看」按钮(展开/收起交接正文,生成后自动刷新)。

## 功能

1. **自动压缩接管**:压缩比例(20%–80%)即时打补丁到每个压缩引擎(`agent/created`、`agent/status=idle`、`agent/pre-step` 三重再断言,新会话自动同步),持久化到 `~/.dsh/compact-control.json`(与 dsh-compact-threshold 共用同一文件,两者可共存、互相同步)。不依赖该插件。
2. **大输出卸载**:超过 `replaceTriggerBytes` 的工具结果按行对齐分块,全文存入按项目分库的 SQLite(FTS5),模型视图只留最相关块摘要与检索指针;会话日志始终无损,索引只是派生缓存。
3. **检索取回**:`ctx_search`(中文友好的混合排序:FTS5 召回 + 时效融合 + 子串精排)+ `ctx_resume`(按序号取回完整块)+ `ctx_stats`(存储统计),零信息损失。
4. **跨会话交接**:`ctx_handoff`(read/write/append)把任务总结写进按项目固定的 HANDOFF.md,旧版本带时间戳存档于 `handoff/history/`(最多 50 份);内容同步入 FTS 索引可被 `ctx_search` 检索。文件为普通 Markdown,用户可直接查看编辑。
5. **一键生成交接**(0.3.0+):面板按钮 → Host 经 `agent.session.deriveMessages()` 直读模型视角历史 → 压缩为对话转录(跳过 system/developer/推理块/注入上下文;工具调用压成一行、工具结果截断)→ 超长做头尾截断(默认上限 `handoffMaxInputBytes`=128 KB)→ 已有 HANDOFF.md 作为「先前状态」一并喂入 → `llm.stream()` 单次请求(`system` 携带五节格式规范,不设 `purpose`)收集 `text-delta` → 渲染模板经 `HandoffStore.write()` 覆盖写入(旧版存档)→ FTS 索引。总结模型取 `overrides.json` 的 `handoffModel`(面板下拉持久化),缺省回落会话 `requestHeader().config`;会话忙时拒绝;5 分钟 AbortController 超时。模型列表经 `llm.listProviders()`/`llm.listModels()` 枚举,Host 缓存 5 分钟。

## 使用方法

1. 在 profile 的 `package.json` 加入依赖与 include(见 README),重启 dsh,浏览器刷新一次。
2. 日常无需操作:大输出自动入库、自动替换。
3. 需要调压缩比例时:打开面板拖滑杆 → 保存(即时生效)。
4. 需要找回某条被替换的大输出时:让模型调用 `ctx_search` / `ctx_resume`。
5. 需要交接时:面板点「生成交接」,或让模型调用 `ctx_handoff`;新窗口说「读一下 handoff」。

## 配置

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

运行时改动(开关/阈值/压缩比例/交接总结模型 `handoffModel`)持久化于 `dataDir/overrides.json` 与 `~/.dsh/compact-control.json`,不写 profile。

## 数据

每个项目(会话工作目录哈希)一个 `store.db`(WAL)。表:`journal`(每次替换一行)、`chunks`(完整块文本)、`chunks_idx`(FTS5 无内容索引,存 JS 分词后的文本:中文单字+二元组,英文小写词)。旧版 `chunks_fts` 索引在打开时自动迁移重建,原文不丢。交接文件存于同目录 `handoff/HANDOFF.md` + `handoff/history/`。

## 兼容性与升级

- 开发与测试环境:**DSH 0.3.0-rc.2 桌面版**;`engines.dsh` 声明 `>=0.3.0-rc.2`,允许 0.3.x 及未来更高版本安装。
- 依赖的稳定契约:`tools/post-execute` 钩子、`agents`/`agentPresets`/`tokenMeter`/`llm` 服务、压缩引擎 `config.thresholdRatio` 与 `compactNow`、槽位 `conversation.input.left`、`connection.fetch` 路由、客户端模块 loader;0.3.0 起另依赖 `agent.session.deriveMessages()`、`llm.stream()`(GenerateOptions.system + StreamChunk text-delta/finish)、`llm.listProviders()`/`llm.listModels()`;以及 Node 22+ 内置 `node:sqlite`(FTS5)。
- 若未来版本改动任一契约,对应功能单独降级:胶囊/面板有 ErrorBoundary 兜底(报错只显示 ERR 文案,不拖垮会话);压缩接管失败时回落到 DSH 默认比例。
- 其他版本 DSH 未逐一实测;遇到加载问题请提 issue 附上 DSH 版本与报错。

## Limits

- 中文检索为「单字+二元组」索引 + 子串精排的混合方案,非真正分词(无外部词典依赖);生僻词组可能召回略宽,由精排兜底。
- 时效融合权重(0.7 相关 / 0.3 时效,约 3 天衰减)为经验值,未做 A/B 调优。
- 一键交接为单次总结请求(无 map-reduce 分段摘要):超长会话靠头尾截断保头尾、弃中间;截断中段的细节可能丢失,必要时用 `ctx_search` 补查原始记录。
