#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Build the Chinese deliverable from scrape_page.py output + translated.json.

Creates on the Desktop (never overwrites an existing folder):
  <name>/index.html          offline Chinese article + gallery
  <name>/中文介绍.md          full translation, image list, original text
  <name>/images/            all downloaded images
  <name>.zip                UTF-8-named archive of the folder
"""

import argparse
import datetime
import html
import json
import os
import re
import shutil
import sys
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
CSS_PATH = os.path.join(HERE, "..", "assets", "style.css")


def esc(s):
    return html.escape(str(s or ""), quote=True)


def safe_name(s):
    s = re.sub(r"[\\/:*?\"<>|\r\n\t]", " ", s or "")
    s = re.sub(r"\s+", " ", s).strip().strip(".")
    return (s[:44] or "网页").strip()


def unique_dir(desktop, name):
    p = os.path.join(desktop, name)
    if not os.path.exists(p):
        return p
    i = 2
    while os.path.exists(os.path.join(desktop, "%s-%d" % (name, i))):
        i += 1
    return os.path.join(desktop, "%s-%d" % (name, i))


def figure_html(b, caption, single=True):
    f = b["file"]
    num = re.match(r"\d+", f)
    num = num.group(0) if num else ""
    cap = caption or ("图片 " + num if num else "图片")
    label = ("%s · %s" % (num, cap)) if num and not cap.startswith(num) else cap
    return ('<figure><a href="images/{f}" target="_blank">'
            '<img src="images/{f}" alt="{cap}" loading="lazy"></a>'
            '<figcaption>{label}</figcaption></figure>').format(
                f=esc(f), cap=esc(cap), label=esc(label))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("work_dir")
    ap.add_argument("--name", default="")
    ap.add_argument("--desktop", "--out", dest="desktop",
                    default=os.path.expanduser("~/Desktop"),
                    help="output directory (the console passes each task's chosen folder)")
    ap.add_argument("--no-zip", action="store_true")
    args = ap.parse_args()

    wd = os.path.abspath(args.work_dir)
    cpath = os.path.join(wd, "content.json")
    tpath = os.path.join(wd, "translated.json")
    for p in (cpath, tpath, os.path.join(wd, "images")):
        if not os.path.exists(p):
            raise SystemExit("missing required input: " + p)
    content = json.load(open(cpath, encoding="utf-8"))
    tr = json.load(open(tpath, encoding="utf-8"))

    blocks = content["blocks"]
    texts = [b for b in blocks if b["type"] == "text"]
    paragraphs = tr.get("paragraphs") or []
    if len(paragraphs) != len(texts):
        raise SystemExit(
            "translated.json paragraphs=%d but content.json has %d text blocks. "
            "Translate every text block in order, keeping the same count."
            % (len(paragraphs), len(texts)))
    captions = tr.get("captions") or {}
    meta = tr.get("meta") or []
    notes = list(tr.get("notes") or [])
    original = tr.get("original_text") or [b["text"] for b in texts]
    copyright_note = tr.get("copyright_note") or (
        "图片与文字版权归原作者及 %s 所有，仅供个人学习参考使用。" % content.get("site", "原网站"))

    # Auto-note about captions, so a guessed description is never passed off as original.
    alts = [b.get("alt", "") for b in blocks if b.get("type") in ("image", "cover")]
    if not any(a.strip() for a in alts):
        auto_note = ("原网页所有图片均未附图注（alt 属性为空）。交付物中的中文图注为便于查阅、"
                     "依据画面内容所作的中性标注，并非原文内容，仅供参考；技术图纸的具体图名"
                     "请以图内文字为准。")
    else:
        auto_note = ("中文图注中依据画面内容补充的部分为便于查阅的参考标注，并非原文内容；"
                     "请以原图内文字为准。")
    if not any("图注" in n for n in notes):
        notes.append(auto_note)
    notes.append(copyright_note)

    title_zh = tr.get("title_zh") or content["title"]
    subtitle_zh = tr.get("subtitle_zh") or ""
    site = content.get("site", "")
    source = content.get("effective_url") or content.get("source_url", "")
    today = datetime.date.today().strftime("%Y 年 %m 月 %d 日")
    cover = content.get("cover")

    css = open(CSS_PATH, encoding="utf-8").read() if os.path.exists(CSS_PATH) else ""

    # ---------- HTML ----------
    parts = ['<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8">',
             '<meta name="viewport" content="width=device-width, initial-scale=1">',
             '<title>%s</title><style>%s</style></head><body><div class="wrap">' % (esc(title_zh), css),
             '<header><p class="eyebrow">%s · 中文图文版</p>' % esc(site or "网页整理"),
             '<h1>%s</h1>' % esc(title_zh)]
    if subtitle_zh:
        parts.append('<p class="sub">%s</p>' % esc(subtitle_zh))
    if cover:
        parts.append('<div class="cover"><img src="images/%s" alt="%s"></div>'
                     % (esc(cover), esc(title_zh)))
    parts.append('</header>')

    if meta:
        parts.append('<section><h2>项目信息</h2><div class="facts"><dl>')
        for k, v in meta:
            parts.append('<div class="row"><dt>%s</dt><dd>%s</dd></div>' % (esc(k), esc(v)))
        parts.append('</dl></div></section>')

    parts.append('<section><h2>正文</h2>')
    prose_buf, img_buf = [], []
    ti = 0
    warnings = []

    def flush_prose():
        if prose_buf:
            parts.append('<div class="prose">%s</div>'
                         % "".join("<p>%s</p>" % esc(t) for t in prose_buf))
            prose_buf.clear()

    def flush_imgs():
        if not img_buf:
            return
        figs = [figure_html(b, captions.get(b["file"], "")) for b in img_buf]
        if len(figs) == 1:
            parts.append('<div class="single">%s</div>' % figs[0])
        else:
            parts.append('<div class="gallery">%s</div>' % "".join(figs))
        img_buf.clear()

    for b in blocks:
        if b["type"] == "text":
            flush_imgs()
            prose_buf.append(paragraphs[ti])
            ti += 1
        elif b["type"] == "image":
            flush_prose()
            img_buf.append(b)
        elif b["type"] == "cover":
            continue
    flush_prose()
    flush_imgs()
    parts.append('</section>')

    if notes:
        parts.append('<section><h2>说明</h2>%s</section>'
                     % "".join('<p class="note" style="margin-top:12px">%s</p>' % esc(n) for n in notes))
    parts.append('<footer><p>原文来源：%s<br><a href="%s" target="_blank">%s</a></p>'
                 '<p>整理日期：%s　|　点击任一图片可查看原尺寸大图。完整译文与原文对照见同目录「中文介绍.md」。</p></footer>'
                 % (esc(site or "原网站"), esc(source), esc(source), today))
    parts.append('</div></body></html>')
    html_doc = "\n".join(parts)

    # ---------- Markdown ----------
    md = ["# %s" % title_zh, ""]
    if subtitle_zh:
        md += [subtitle_zh, ""]
    md += ["> 原文为外文，以下为全文中文翻译", "> 来源：%s" % source,
           "> 整理日期：%s" % today, "", "---", ""]
    if meta:
        md += ["## 项目信息", "", "| 项目 | 内容 |", "| --- | --- |"]
        md += ["| %s | %s |" % (k, str(v).replace("|", "\\|")) for k, v in meta]
        md += [""]
    md += ["---", "", "## 正文（中文译文）", ""]
    ti = 0
    for b in blocks:
        if b["type"] == "text":
            md += [paragraphs[ti], ""]
            ti += 1
        elif b["type"] in ("image", "cover"):
            cap = captions.get(b["file"], "")
            md.append("[[图片 %s%s]]" % (b["file"], "｜" + cap if cap else ""))
            md.append("")
    image_meta = {m["file"]: m for m in content.get("images", [])}
    md += ["---", "", "## 图片清单", ""]
    md += ["`images/` 内共 %d 张图片，编号与网页正文顺序一致。" % len(image_meta), "",
           "| 文件 | 画面内容（参考标注） | 尺寸 |", "| --- | --- | --- |"]
    for b in blocks:
        if b["type"] not in ("image", "cover"):
            continue
        m = image_meta.get(b["file"], {})
        size = "%s×%s" % (m.get("width", "?"), m.get("height", "?"))
        md.append("| %s | %s | %s |" % (b["file"], captions.get(b["file"], "—"), size))
    md += ["", "> 说明：原站图片大多无图注；上表标注为依据画面内容所作的中性标注，仅供参考，非原文内容。", ""]
    if notes:
        md += ["## 备注", ""] + ["- " + n for n in notes] + [""]
    if original:
        md += ["---", "", "## 附：原文（供核对）", ""]
        md += ["> " + o.replace("\n", " ") for o in original] + [""]
    md += ["---", "", "双击同目录下 `index.html` 可在浏览器中查看完整中文图文页。", ""]
    md_text = "\n".join(md)

    # ---------- Deliver ----------
    desktop = os.path.abspath(args.desktop)
    os.makedirs(desktop, exist_ok=True)
    name = safe_name(args.name or (title_zh + "_中文资料包"))
    dest = unique_dir(desktop, name)
    os.makedirs(os.path.join(dest, "images"))
    src_imgs = os.path.join(wd, "images")
    copied = 0
    for f in sorted(os.listdir(src_imgs)):
        if f.startswith(".") or f.startswith("_dl_"):
            continue
        p = os.path.join(src_imgs, f)
        if os.path.isfile(p):
            shutil.copy2(p, os.path.join(dest, "images", f))
            copied += 1
    with open(os.path.join(dest, "index.html"), "w", encoding="utf-8") as f:
        f.write(html_doc)
    with open(os.path.join(dest, "中文介绍.md"), "w", encoding="utf-8") as f:
        f.write(md_text)

    missing = []
    for m in re.findall(r'(?:src|href)="(images/[^"]+)"', html_doc):
        if not os.path.exists(os.path.join(dest, m)):
            missing.append(m)

    zip_path = ""
    if not args.no_zip:
        zip_path = os.path.join(desktop, os.path.basename(dest) + ".zip")
        with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED, compresslevel=8) as z:
            for dirpath, dirs, files in os.walk(dest):
                dirs[:] = [d for d in dirs if not d.startswith(".")]
                for fn in sorted(files):
                    if fn.startswith("."):
                        continue
                    p = os.path.join(dirpath, fn)
                    info = zipfile.ZipInfo.from_file(p, os.path.relpath(p, desktop))
                    info.compress_type = zipfile.ZIP_DEFLATED
                    info.flag_bits |= 0x800  # UTF-8 filenames
                    with open(p, "rb") as fh:
                        z.writestr(info, fh.read())

    print(json.dumps({
        "folder": dest,
        "zip": zip_path,
        "html": os.path.join(dest, "index.html"),
        "markdown": os.path.join(dest, "中文介绍.md"),
        "images": copied,
        "paragraphs": len(paragraphs),
        "meta_rows": len(meta),
        "missing_image_refs": missing,
        "zip_bytes": os.path.getsize(zip_path) if zip_path else 0,
        "warnings": warnings,
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
