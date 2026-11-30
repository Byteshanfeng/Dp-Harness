---
description: "建筑桌面分发版内置本地插件，无需官方账号登录即可进入项目工作区。"
kind: "package-bundle"
---

# 建筑桌面分发版

[English](README.md) | 中文

## 概述

本 bundle 随可选的建筑桌面分发版提供。新安装直接打开本地工作区，用户选择项目目录，并在设置中填写模型厂商 API Key。普通桌面版保留账号欢迎页。本机接口鉴权和工具审批继续启用。

抓取小红书分享链接时，工具免登录访问公开手机网页，提取对应笔记的正文、作者，并按原顺序保存配图。可直接粘贴整段分享文案，工具使用其中唯一的笔记链接。网页提示仅限 App 查看时，任务会提示在小红书 App 中打开原笔记。站点要求登录或安全验证，或返回空笔记时，抓取在打包前停止并说明原因，提示检查访问权限或重新分享。

## 目录

- [使用](#use-this-package)
- [外部软件](#external-software)
- [实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## 使用

完成仓库构建后，在受支持的桌面启动命令前设置 `DSH_DESKTOP_DISTRIBUTION=architecture`。开发启动使用独立依赖项目，从仓库源码生成插件归档，并链接同一份 Host 包。安装包运行时包含这些依赖及自身的产品默认配置。

```sh
DSH_DESKTOP_DISTRIBUTION=architecture pnpm run start:desktop
```

分发版包含建筑预设、IFClite MCP、CAD、Blender 集成、生图、媒体处理、识图路由、上下文压缩和用量统计。凭据、用户 profile、模型反代配置和开发目录不会复制进安装包。首次默认值仅用于新建 profile，现有 profile 保留原先选择。

点击“添加工作区”选择本地项目目录，新建会话后选择“建筑设计”。发送请求前，在设置中配置模型访问。输入文件、审批和成果目录见[建筑工作流](../dsh-architecture-bundle/README.zh.md)。

内置的 `webpage-zh-package` 技能使用当前对话模型翻译网页正文，将下载图片与离线 HTML、Markdown、ZIP 一起交付。可以输入“把这个网页翻译成中文，保留图片并打包到当前项目目录”。默认保存到项目下的 `网页资料包` 目录；指定保存位置时使用该位置。网页、图片及重定向仅使用 HTTP 或 HTTPS，ZIP 直接存储已压缩的图片并压缩文本条目。抓取时在下载图片前排除带有相关项目或推荐文章标记的区块。HTML 和 Markdown 根据实际保留及翻译的段落标注正文。成功下载的插图保留在原文对应段落的位置。脚本使用桌面端内置 Python，抓取另需 PATH 中的 `curl`。批量操作与会话独立队列见右侧栏的[网页资料包](../dsh-webpage-package/README.zh.md)。独立批量控制台使用另一套队列。

<a id="external-software"></a>
## 外部软件

Node 和 Python 使用桌面端的主运行时，IFClite 和默认 CAD 内核通过包依赖提供。未设置 `DSH_DESKTOP_EXTERNAL_TOOLS_DIR` 时，建筑安装包会为 Mac Apple Silicon 自动准备固定版本的 Blender。照片建模与 DWG、SKP、STL 导出可在标准版中完成。需要 FreeCAD 原生建模或 STEP 执行器时，从 [FreeCAD 官方发行页](https://github.com/FreeCAD/FreeCAD/releases/tag/1.1.4) 下载 macOS ARM64 安装镜像，将 FreeCAD.app 拖到“应用程序”目录，再重新打开 Turing Harness。软件锁文件记录官方下载地址、SHA-256、版本和源码发行地址；准备流程保留软件许可文件并写入第三方说明。构建离线全量包时，给 prepare-architecture-software 传入 `--with-freecad`，再将 `DSH_DESKTOP_EXTERNAL_TOOLS_DIR` 指向生成的工具目录，其他目标平台必须显式提供该目录。开发启动未配置工具目录时，仍查找本机已安装的软件。

该目录包含 `tools.json`、完整软件文件、依赖和许可说明。可执行文件路径相对此目录，使用正斜杠。仅接受 `blender`、`freecad` 和 `tesseract` 条目，各条目可以省略。平台和架构必须与安装包一致。

```json
{
  "schemaVersion": 1,
  "platform": "darwin",
  "arch": "arm64",
  "tools": { "blender": "Blender.app/Contents/MacOS/Blender" }
}
```

软件资源纳入运行时完整性清单，并解包到 `app.asar.unpacked/dsh/external-tools`，供原生进程执行。启动时根据安装或搬迁后的位置解析路径，设置 `DSH_BLENDER_EXE`、`FREECAD_BIN`，并将可执行文件目录加入 PATH。文件缺失、平台不匹配或链接指向资源目录外会使校验失败。建筑安装包在应用组装前后分别运行 Blender 场景、GLB 导出和 CPU 渲染；随包提供 FreeCAD 时还验证其原生文件和 STEP 导出；macOS 验收仅使用系统 PATH，并使用独立的软件配置目录。 准备流程安装编译后的 `sitecustomize` 初始化文件，并将源码保留在 `support/`；这些初始化禁止两套软件向只读资源写入字节码，同时保留 Blender 上游的库初始化逻辑。在初始化之前加载的编码模块和 site 辅助模块使用预编译的哈希缓存。初始化文件发生冲突时，准备流程会停止并要求检查。

<a id="understand-the-implementation"></a>
## 实现

<details>
<summary>实现细节</summary>

bundle 补丁关闭官方账号界面、账号模型提供方和产品分析，并通过共用的文件系统技能提供方挂载随包网页技能。`desktop-distribution.json` 指定工作区启动及初始 bundle 列表。Desktop Host 从运行时包清单解析插件，因此安装后的客户端不依赖仓库路径，也不需要在 profile 初始化时下载插件。已有账号凭据不会被删除。

</details>

<a id="model-experience"></a>
## 模型体验

技能目录包含 `webpage-zh-package`。加载后会记录网页抓取、使用当前对话模型翻译和通过 `present` 交付的指令。Python 脚本和翻译参考按需读取，不需要另配翻译 API 凭据。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与待办

官方软件自动准备仅在 Mac Apple Silicon 上验收。其他平台需要提供完整软件资源并进行原生验收。模型 API Key 和用户项目不会打包。未签名本地包用于验收，客户发行包的签名和公证仍属于单独的发布操作。

## 开发说明

无。
