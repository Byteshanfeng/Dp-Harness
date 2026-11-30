---
name: webpage-zh-package
description: 把任意网页的正文文字与图片抓取下来、译为简体中文，并生成可离线浏览的中文图文页、Markdown 文档与 zip 压缩包；支持本地控制台批量导入链接、选择成果保存位置、跟踪执行进度。当用户给出一个网址并说「转成中文」「翻译这个页面」「把图片和介绍文字下载/打包到桌面」「做个中文图文版」，或说「处理控制台任务」「按控制台执行」「任务队列」，或要求批量处理建筑、设计、产品类图文页面时，应使用本技能。关键词：网页翻译、图文中文版、网页图片打包、网页存档、批量链接、进度跟踪、保存位置、控制台、scrape page、translate webpage to Chinese。
agent_created: true
---

# 网页图文中文打包

## 概述

把「贴一个网址」变成一套固定动作：抓取页面正文与按序原图 → 逐块译成简体中文 → 交付中文图文页 `index.html`、`中文介绍.md`、`images/` 与同名 `.zip`。抓取与打包由随附脚本确定性完成，翻译由执行本技能的模型完成。另有本地控制台，用于批量导入链接、选择保存位置与跟踪每个任务的进度。

## 何时使用

- 用户给出一个或多个 `http(s)://` 地址，并要求翻译、转成中文、下载图片、打包到桌面。
- 用户只贴一个链接、上下文明显是「照上次那样处理」（沿用同一流程，无需重新确认步骤）。
- 用户说「处理控制台里的任务」「按控制台执行」「任务队列」「看进度」，或粘贴了控制台生成的指令。
- 用户要求对已抓取的页面改译文、改图注或重新打包。

不适用：用户只想要一段网页摘要/问答（不要生成整套交付物）；用户要求编辑某个已有 Office 文档。

## 工作流

### 第 1 步 · 抓取

```bash
python3 ~/.workbuddy/skills/webpage-zh-package/scripts/scrape_page.py "<URL>" \
  --work-dir /tmp/webpage-zh-package/<短标识>
```

- 脚本输出 JSON 摘要（工作目录、标题、文本块数、图片数、封面、警告、所用正文容器）。
- 产物：`page.html`、`content.json`、`content_preview.md`、`images/`。
- 常用参数：`--selector ".post-body"` 强制指定正文容器；`--max-images N`；`--no-cover`。
- 多个网址时逐个建立独立工作目录，各自打包，最后在回复中汇总。
- 保留工作目录，不要删除；后续改译文重打包时会复用。

### 第 2 步 · 核对抓取结果（不可跳过）

读取 `content_preview.md`，确认三件事：

1. **正文容器是否选对**：不应混入站点 logo、侧栏推荐图、头像、广告缩略图；不应漏掉正文段落。
2. **图片是否完整、顺序是否与原文一致**：`images/` 里的编号应与正文插图顺序一致。
3. **文本块是否完整**：`content.json` 的 `extra_text` 常用于补充项目参数表与署名。

发现选错容器时，用 `--selector` 重跑（选择器支持 `.class`、`#id`、`tag`），不要靠猜来补内容。若页面由 JavaScript 渲染导致图片或正文缺失，用网页抓取工具补取文字或图片 URL，必要时把补下的图片放进 `images/` 并同步更新 `content.json` 的 `images` 与 `blocks`。抓取失败时如实报告，不要假装成功。

### 第 3 步 · 翻译并写 translated.json

先读 `content.json` 与 `content_preview.md`，再按 `references/translation-schema.md` 写 `translated.json` 到同一工作目录。

要点：

- `paragraphs` 数量必须与 `content.json` 中 `type == "text"` 的块数完全一致，逐块对应；短署名、栏目标签也要翻译，不要丢弃。
- `meta` 从 `extra_text` 中提取项目参数；原网页留空的字段写「原网页未填写」，不要补数值。
- `captions` 以图片文件名为键，写中性画面标注；无法确认的图纸写「技术图纸 · 含文字标注的图纸」。
- 全文忠实翻译，简体中文，专有名词保留原文；不把推测写成结论。
- 不必手抄英文原文，`original_text` 缺省时脚本自动补齐对照章节；`notes` 中的「图注为参考标注」声明也不要删。

### 第 4 步 · 生成交付物

```bash
python3 ~/.workbuddy/skills/webpage-zh-package/scripts/build_package.py /tmp/webpage-zh-package/<短标识> \
  --name "<标题>_中文资料包" --out ~/Desktop
```

`--out` 与 `--desktop` 等价，都是成果保存目录；控制台模式下传任务里的 `dest`。

- 脚本自建 `index.html`（样式内联，可离线双击打开）、`中文介绍.md`、`images/` 与 UTF-8 文件名的 `.zip`。
- 目标文件夹已存在时自动加 `-2`、`-3` 后缀，**绝不覆盖或删除**已有交付物。
- 检查输出 JSON 里的 `missing_image_refs` 必须为空；非空说明有图片引用缺失，需修复后重跑。
- 用 `present_files` 依次展示 `index.html`、`.zip`、`中文介绍.md`。

### 第 5 步 · 汇报

说明交付路径、图片张数、译文段落数、原网页留空字段与图注性质，并提醒版权归原作者、仅供个人学习参考。不要把自动生成的参考图注说成原文内容。

## 控制台模式（批量导入 / 自选保存位置 / 进度跟踪）

用户可双击桌面的「启动控制台.command」打开 `http://127.0.0.1:8765`，在页面里批量粘贴或从 txt 导入链接、选择成果保存位置、加入队列，再复制指令发到对话。出现「处理控制台任务」「按控制台执行」「任务队列」「看进度」等说法时走本模式。

任务数据统一存放在 `~/.workbuddy/webpage-zh-console/tasks.json`，只通过 `scripts/task_manager.py` 读写（下方命令中的 `TM` 代表该脚本绝对路径）。

1. `python3 $TM list` 查看队列。
2. 反复执行 `python3 $TM next` 领取任务，直到输出 `null`。任务字段：`id`、`url`、`dest`（用户选的保存位置）、`name`（可选命名）。**保存位置一律取 `dest`，不要改回桌面、也不要再问用户。**
3. 对每个任务按「工作流」第 1–4 步执行，`--work-dir` 用 `/tmp/webpage-zh-package/<任务id>`；打包时 `build_package.py ... --out "<dest>" --name "<任务 name 或译文标题>"`。
4. **每个阶段都要回报进度**，否则控制台看不到变化：
   - 抓取前：`$TM update --id <id> --stage 抓取网页 --note "正在抓取 <域名>"`
   - 图片下载完：`$TM update --id <id> --stage 下载图片 --note "已下载 N 张原图"`
   - 译文写完：`$TM update --id <id> --stage 翻译正文 --note "共 N 段译文"`
   - 打包时：`$TM update --id <id> --stage 打包交付 --note "生成图文页与压缩包"`
   - 完成：`$TM done --id <id> --result "<文件夹>" --zip "<压缩包>"`
   - 失败：`$TM fail --id <id> --note "<原因>"`，然后继续下一个任务，不要中断整批。
   - 可用 `--percent N` 覆盖阶段默认百分比。
5. 全部结束后汇报每个任务的成果路径，提示可在控制台点「打开文件夹」。

控制台只负责导入、展示与调度，翻译仍由对话内的模型完成，不调用外部翻译 API。任务失败时如实写入原因，不要标成完成。控制台服务只监听 127.0.0.1，需保持启动时的终端窗口开启。

## 固定交付偏好

- 默认交付到桌面；控制台任务按用户在页面选择的 `dest` 交付。**文件夹与 zip 同时保留**，不删除任何已生成版本。
- 图片按网页原顺序编号、不裁切、不压缩画质，保留站点提供的原始分辨率。
- 中文文档附原文对照，便于人工复核；译文与推测明确区分。
- 图注、空白字段、版权提示按 `references/translation-schema.md` 处理。
- 页面为浅色主题、简体中文、可离线浏览（不引用外部 CSS/JS/字体）。

## 异常处理

| 现象 | 处理 |
| --- | --- |
| HTTP 403 / 空页面 | 脚本已带常见 UA 与 Referer；仍失败则用网页抓取工具取文字，并在回复中说明图片可能不全 |
| 图片是懒加载 | 脚本已覆盖 `data-src`、`data-original`、`srcset`、包裹大图的 `<a href>`；仍遗漏时查 `page.html` 手动补 |
| 正文混入侧栏/推荐图 | 用 `--selector` 指定正文容器重跑 |
| 页面本来就是中文 | `paragraphs` 原样保留，在 `notes` 注明「原文已是中文，仅做整理与排版」 |
| 译文段落数不匹配 | 打包脚本会报错；补齐 `paragraphs` 后重跑，不要删减文本块 |
| 图片很多（>60） | 默认上限 60 张，按需调 `--max-images` 并在回复中说明 |
| 文档/百科类页面文本块极多 | 逐块翻译会很冗长；先确认用户要全文还是只要介绍段落，只处理主干时在 `notes` 中写明范围 |
| 目标站点网络不通 | 如实报告抓取失败，不要用编造的内容生成交付物 |

## 随附资源

- `scripts/scrape_page.py` — 通用抓取：正文容器识别、按序图片、并发下载、有效性校验、输出 `content.json` 与预览。
- `scripts/build_package.py` — 依据 `translated.json` 生成中文图文页、Markdown、指定目录文件夹与 zip。
- `scripts/task_manager.py` — 控制台任务队列：领取任务、阶段/百分比/日志更新、生成对话指令。
- `scripts/console_server.py` — 仅监听 127.0.0.1 的本地控制台服务（默认端口 8765）。
- `assets/console.html` — 控制台页面：批量导入链接、选择保存位置、进度看板、打开成果。
- `assets/style.css` — 浅色中文图文页样式，打包时内联进 HTML。
- `references/translation-schema.md` — `translated.json` 字段规范与翻译、标注规则，写译文前必读。

桌面的 `启动控制台.command` 是控制台入口；`一键安装.command` 用于把技能装到 `~/.workbuddy/skills/`。
