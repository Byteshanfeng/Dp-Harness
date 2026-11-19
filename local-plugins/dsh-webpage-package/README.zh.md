---
description: "Harness 左侧主导航中按会话隔离的网页中文离线资料包队列。"
kind: "package-bundle"
---
# 网页资料包

[English](README.md) | 中文

## 概述

本地 bundle 在左侧主导航提供网页资料包页面。每个网址在普通 Harness 工作会话中运行随附的 `webpage-zh-package` 技能，使用来源会话选定的模型。成果包含中文正文、下载的图片、离线 HTML、Markdown 和 ZIP。

## 目录

- [使用面板](#use-the-panel)
- [执行与恢复](#execution-and-recovery)
- [配置](#configuration)
- [实现](#implementation)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)

<a id="use-the-panel"></a>
## 使用面板

从左侧主导航打开“网页资料包”，页面自动沿用当前会话的本地工作区和模型。每行粘贴一个 HTTP(S) 链接，或导入 TXT、CSV。CSV 接受 `url`、`网址`、`链接` 列；没有网址表头时使用第一列。支持引号内的逗号；行格式错误时整批拒绝导入。同一批次内规范化后重复的链接只执行一次。

保存目录留空时使用项目的 `网页资料包` 子目录，也可选择 Host 电脑上的绝对目录。点击“开始制作”将整批加入队列。每次尝试预留新成果子目录；重试保留此前文件，并复用项目 `.dsh/webpage-package` 目录中同一任务经过校验的抓取结果与译文。HTML 和 Markdown 在现有文档侧栏打开；ZIP 和成果文件夹通过 Host 的桌面文件处理程序打开。“执行详情”打开工作会话及审批请求。任务卡片按添加顺序倒序显示，最新任务在最上方，并显示文章名称和网站。清除已结束记录仅删除队列条目，不删除文件或工作会话日志。

<a id="execution-and-recovery"></a>
## 执行与恢复

队列和输入草稿按会话隔离。请求通过标准存储域持久保存；localStorage 可用时，浏览器本地草稿在刷新后保留。批次在提交时记录项目和模型，重试沿用该选择。每个会话一次处理一个网址，并遵守配置的 Host 并发上限。单个网址失败不影响剩余队列。

进度条依据已提交的工具事件显示抓取、翻译、打包和核验阶段。权限请求未决时显示“等待授权”和“查看授权”操作；审批结束前保留当前阶段。实色段表示已结束的阶段，当前阶段以呼吸动画显示。阶段数量不表示耗时比例或剩余时间。首次核验成功后即可在任务卡打开成果，此时工作会话仍在完成交付。只有工作会话成功结束，且资料目录与 ZIP 通过核验，任务才会完成。核验拒绝符号链接、尝试目录以外的路径、缺失的 HTML 或 Markdown，以及 ZIP 条目和本地文件的差异。核验确认文件完整性；翻译质量和网页内容完整程度仍需人工检查。

“取消”只停止该队列任务的工作会话。队列记录或工作进度变化时，轮询才重新传输任务列表。关闭面板停止轮询，Host 任务继续执行。正常关闭客户端会取消并等待工作会话结束。重启时，运行中或取消中的任务标记为“已中断”，需要点击“重试”；排队任务自动继续。存储失败时停止启动新任务，并显示可操作的错误。提交响应不明确时，可在当前页面使用同一请求标识重试。

<a id="configuration"></a>
## 配置

本 bundle 随建筑桌面发行版提供。Host 插件依赖 Connection、存储域、Session 投影、Session 控制器、Agent 注册表和预设注册表，同时必须安装随附技能提供器。开发时使用 `pnpm --dir local-plugins/dsh-webpage-package run build` 构建客户端，通过 `dsh` profile 启动应用。

`webpage-package` 配置项包括 `agentPreset`（默认 `standard`）、`maxURLs`（每次导入 50 个）、`maxTasks`（每会话保留 200 条记录）、`maxConcurrent`（Host 并发 2 个）、`maxImportBytes`（1 MiB）、`maxOutputBytes`（压缩前后各 256 MiB）、`taskTimeoutMs`（30 分钟）、`scriptTimeoutMs`（120000，请求的 shell 前台等待时间）和 `pollIntervalMs`（1500）。预设必须提供技能、文件和 shell 工具。Desktop 通过 `load_workspace_dependencies` 提供 Python；技能还要求 PATH 中有 `curl`。工作会话工具继续遵守 Harness 文件权限、审批与沙箱设置。

<a id="implementation"></a>
## 实现

<details>
<summary>实现细节</summary>

仅所有者可访问的 Connection Fetch 路由校验请求 JSON 后修改 `webpage_package` 存储域。队列负责串行持久写入和有上限的 Agent 生命周期。每个工作会话挂载配置的预设和作用于本会话的 `webpage_package_complete` 核验工具，记录普通用户提示、工具调用和回合结束。固定大小的 Session 投影读取执行阶段和已核验的工具输出；归约器不执行 I/O。浏览器组件通过注入接收本地化文案、操作回调和渲染器绑定的队列 hook。插件卸载时撤销路由和界面、停止轮询、等待所拥有的 Agent 结束，并关闭存储域。

</details>

<a id="model-experience"></a>
## 模型体验

工作会话使用来源模型，不需要第二套翻译凭据。已记录的提示要求同时加载技能与 Python、一次读取完整翻译输入、合并译文写入与打包命令、核验并通过 `present` 交付。抓取检查点核对正文和图片的 SHA-256；缓存译文必须匹配源文件校验和且字段有效。重新抓取保留旧目录。shell 超时仍受执行器配置限制；转入后台的命令可能需要额外轮询。完成核验工具只在工作会话中可用，仅读取文件，不修改文件。主会话历史不会收到生成的工作提示。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与后续工作

目录和系统打开操作指向 Host 电脑。远程部署的 Web 实例需要本地配套程序才能浏览或操作访问者电脑的本地文件。Fetch 路由仅供所有者访问，不实现客户账号或租户授权。受保护或高度动态的网页可能需要浏览器辅助；失败或不完整的任务保留记录供检查与重试。取消保留部分文件。独立批处理控制台的队列互不相通。

## 开发备注

无。
