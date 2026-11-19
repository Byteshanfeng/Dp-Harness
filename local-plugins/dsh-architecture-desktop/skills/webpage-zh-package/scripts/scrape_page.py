#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Scrape one web page into a work directory.

Produces:
  page.html            raw HTML
  content.json         ordered text/image blocks + image metadata
  content_preview.md   human-readable original text + image list (for the agent to read)
  images/              downloaded full-size content images, numbered in document order

Only the Python standard library plus `curl` is required. Pillow is optional
(used to record dimensions and drop tiny decorative graphics).
"""

import argparse
import concurrent.futures
import datetime
import html as html_lib
import json
import os
import re
import subprocess
import sys
import urllib.parse
from html.parser import HTMLParser

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")

CURL_HTTP = ["curl", "-q", "--globoff", "--proto", "=http,https", "--proto-redir", "=http,https", "-L"]

VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link",
        "meta", "param", "source", "track", "wbr"}
SKIP_TAGS = {"script", "style", "noscript", "svg", "iframe", "form", "nav",
             "footer", "header", "aside", "button", "select", "option"}
TEXT_TAGS = {"p", "li", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote",
             "td", "th", "figcaption", "dt", "dd", "pre", "div"}
TEXT_BLOCK_TAGS = {"p", "li", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote",
                   "td", "th", "figcaption", "dt", "dd", "pre"}
BAD_IMG_WORDS = re.compile(
    r"logo|icon|avatar|sprite|gravatar|placeholder|spacer|emoji|pixel|"
    r"badge|qrcode|qr-code|captcha|/ads?/|advert|banner-top|social|share-|"
    r"btn-|button|loader|loading|blank\.gif", re.I)
IMG_EXT = (".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".tif", ".tiff", ".avif")
CONTENT_TYPE_EXT = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp",
                    "image/gif": ".gif", "image/bmp": ".bmp", "image/avif": ".avif"}


def log(*a):
    print(*a, file=sys.stderr, flush=True)


class Node:
    __slots__ = ("tag", "attrs", "children", "parent")

    def __init__(self, tag, attrs=None, parent=None):
        self.tag = tag
        self.attrs = attrs or {}
        self.children = []
        self.parent = parent

    def cls(self):
        return (self.attrs.get("class") or "").split()

    def ident(self):
        return self.attrs.get("id") or ""


class Tree(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = Node("__root__")
        self.stack = [self.root]
        self.nodes = []

    def handle_starttag(self, tag, attrs):
        d = {}
        for k, v in attrs:
            if k:
                d[k.lower()] = v or ""
        n = Node(tag, d, self.stack[-1])
        self.stack[-1].children.append(n)
        self.nodes.append(n)
        if tag not in VOID:
            self.stack.append(n)

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in VOID and len(self.stack) > 1:
            self.stack.pop()

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i].tag == tag:
                del self.stack[i:]
                return

    def handle_data(self, data):
        if data and self.stack[-1].tag not in SKIP_TAGS:
            self.stack[-1].children.append(data)


def node_text(n, skip_links=False):
    out = []

    def walk(x, in_a):
        if isinstance(x, str):
            out.append(x)
            return
        if x.tag in SKIP_TAGS:
            return
        a = in_a or x.tag == "a"
        if skip_links and a:
            return
        for c in x.children:
            walk(c, a)

    walk(n, False)
    return re.sub(r"\s+", " ", "".join(out)).strip()


def p_text(n):
    """Text that lives in paragraph-ish tags only; ignores nav/link noise."""
    out = []

    def walk(x, good):
        if isinstance(x, str):
            if good:
                out.append(x)
            return
        if x.tag in SKIP_TAGS or x.tag in {"ul", "ol"}:
            return
        g = good or x.tag in TEXT_TAGS
        for c in x.children:
            walk(c, g)

    walk(n, n.tag in TEXT_TAGS)
    return re.sub(r"\s+", " ", "".join(out)).strip()


def count_img(n):
    c = 0

    def walk(x):
        nonlocal c
        if isinstance(x, str):
            return
        if x.tag in SKIP_TAGS:
            return
        if x.tag in ("img", "source"):
            c += 1
        for ch in x.children:
            walk(ch)

    walk(n)
    return c


def selector_match(n, sel):
    sel = sel.strip()
    if sel.startswith("#"):
        return n.ident() == sel[1:]
    if sel.startswith("."):
        return sel[1:] in n.cls()
    t = sel.split(".")[0].split("#")[0]
    return n.tag == t.lower()


def node_depth(n):
    d = 0
    while n.parent is not None:
        d += 1
        n = n.parent
    return d


SEMANTIC_WORDS = ("content", "post-body", "entry", "article-body", "story", "articlebody")


def semantic_bonus(n):
    s = (" ".join(n.cls()) + " " + n.ident()).lower()
    return 300 if any(k in s for k in SEMANTIC_WORDS) else 0


def content_score(n):
    """Reward prose + images, penalise link-dense navigation / related-post rails."""
    link_text = len(node_text(n)) - len(node_text(n, skip_links=True))
    return (len(p_text(n)) + 120 * count_img(n)
            - 3.0 * max(0, link_text) + semantic_bonus(n))


def pick_container(tree, selector=None):
    if selector:
        hits = [n for n in tree.nodes if selector_match(n, selector)]
        if not hits:
            raise SystemExit("selector matched nothing: " + selector)
        return max(hits, key=content_score)

    cands = [n for n in tree.nodes if n.tag in ("article", "main", "div", "section", "body")]
    if not cands:
        return tree.root
    mx = max(content_score(n) for n in cands)
    qualified = [n for n in cands
                 if mx > 0 and content_score(n) >= 0.93 * mx
                 and ((len(p_text(n)) >= 120 and count_img(n) >= 1)
                      or len(p_text(n)) >= 400)]
    if not qualified:
        return max(cands, key=content_score)
    # Among near-best nodes, choose the deepest (= most specific) container.
    return max(qualified, key=lambda n: (node_depth(n), content_score(n)))


def surrounding_text(container, limit=12000):
    """Text of the nearest ancestor that adds metadata (spec tables, credits...)."""
    own = len(node_text(container))
    p = container.parent
    for _ in range(4):
        if p is None:
            break
        if len(node_text(p)) > own + 200:
            return node_text(p)[:limit]
        p = p.parent
    return ""


def abs_url(u, base):
    u = (u or "").strip()
    if not u:
        return ""
    try:
        resolved = urllib.parse.urljoin(base, html_lib.unescape(u))
        parsed = urllib.parse.urlsplit(resolved)
        return resolved if parsed.scheme in ("http", "https") and parsed.hostname else ""
    except ValueError:
        return ""


def from_srcset(v, base):
    """Pick the largest candidate in a srcset attribute."""
    best, bestw = "", -1
    for part in (v or "").split(","):
        bits = part.strip().split()
        if not bits:
            continue
        u = abs_url(bits[0], base)
        w = 0
        if len(bits) > 1:
            m = re.search(r"(\d+)(?:w|x)", bits[1])
            if m:
                w = int(m.group(1))
        if u and w >= bestw:
            best, bestw = u, w
    return best


def image_url(img, base):
    a = img.attrs
    for k in ("data-src", "data-original", "data-lazy-src", "data-url",
              "data-image", "data-full", "src"):
        u = abs_url(a.get(k, ""), base)
        if u and not u.startswith("data:"):
            return u
    u = from_srcset(a.get("srcset") or a.get("data-srcset"), base)
    return u


def looks_like_image(u):
    path = urllib.parse.urlparse(u).path.lower()
    return path.endswith(IMG_EXT) or bool(re.search(r"\.(?:jpe?g|png|webp|gif)", path))


def collect_images(container, base):
    """Return the first content image node for each candidate URL in document order."""
    found = []

    def walk(x):
        if isinstance(x, str):
            return
        if x.tag in SKIP_TAGS:
            return
        if x.tag == "img":
            u = image_url(x, base)
            # A wrapping <a> often points at the full-size original.
            p = x.parent
            if p is not None and p.tag == "a":
                href = abs_url(p.attrs.get("href", ""), base)
                if looks_like_image(href) and not BAD_IMG_WORDS.search(href):
                    u = href
            if u and not BAD_IMG_WORDS.search(u) and not u.startswith("data:"):
                found.append((u, x))
        # <source> is intentionally ignored: <picture> also contains an <img>,
        # and counting both would download the same picture twice.
        for c in x.children:
            walk(c)

    walk(container)
    seen, out = set(), []
    for u, node in found:
        key = re.sub(r"[?#].*$", "", u)
        if key in seen:
            continue
        seen.add(key)
        out.append((u, node))
    return out


def build_blocks(container, image_files, cover_file):
    """Walk the content container in document order, producing text/image blocks."""
    blocks = []
    def add_image(node):
        if node in image_files:
            meta = image_files[node]
            blocks.append({"type": "image", "file": meta["file"], "src": meta["src"],
                           "alt": node.attrs.get("alt", "")})

    def add_text(t):
        t = re.sub(r"\s+", " ", t or "").strip()
        if len(t) < 12 or re.fullmatch(r"[\W\d\s]+", t):
            return
        if not blocks or blocks[-1]["type"] != "text" or blocks[-1]["text"] != t:
            blocks.append({"type": "text", "text": t})

    def images_only(x):
        """Find nested <img> nodes without emitting duplicate text."""
        if isinstance(x, str) or x.tag in SKIP_TAGS:
            return
        if x.tag == "img":
            add_image(x)
            return
        for c in x.children:
            if isinstance(c, Node):
                images_only(c)

    def walk(x):
        if isinstance(x, str):
            return
        if x.tag in SKIP_TAGS:
            return
        if x.tag == "img":
            add_image(x)
            return
        if x.tag == "source":
            return
        if x.tag in TEXT_BLOCK_TAGS:
            add_text(node_text(x))
            for c in x.children:
                if isinstance(c, Node) and c.tag not in TEXT_BLOCK_TAGS:
                    images_only(c)
            return
        direct = " ".join(c for c in x.children if isinstance(c, str)).strip()
        if direct:
            add_text(direct)
        for c in x.children:
            if isinstance(c, Node):
                walk(c)

    walk(container)
    if cover_file:
        blocks.insert(0, {"type": "cover", "file": cover_file, "src": "", "alt": ""})
    return blocks


SIGNS = [(b"\xff\xd8\xff", ".jpg"), (b"\x89PNG\r\n\x1a\n", ".png"),
         (b"GIF87a", ".gif"), (b"GIF89a", ".gif"),
         (b"RIFF", ".webp"), (b"BM", ".bmp")]


def sniff(path):
    with open(path, "rb") as f:
        head = f.read(32)
    for sig, ext in SIGNS:
        if head.startswith(sig):
            if ext == ".webp" and head[8:12] != b"WEBP":
                continue
            return ext
    return ""


def dimensions(path):
    try:
        from PIL import Image
        with Image.open(path) as im:
            return im.size
    except Exception:
        return (0, 0)


def download_one(task):
    idx, u, out_dir, base, ua = task
    ext = os.path.splitext(urllib.parse.urlparse(u).path)[1].lower()
    if ext not in IMG_EXT:
        ext = ".jpg"
    tmp = os.path.join(out_dir, "_dl_%03d%s" % (idx, ext))
    cmd = [*CURL_HTTP, "-s", "--fail", "--compressed", "--max-time", "90",
           "-A", ua, "-e", base, "-D", "-", u, "-o", tmp]
    try:
        r = subprocess.run(cmd, capture_output=True, timeout=100)
        if r.returncode != 0 or not os.path.exists(tmp):
            return idx, None, "curl failed"
        ctype = ""
        for line in r.stdout.decode("utf-8", "ignore").splitlines():
            if line.lower().startswith("content-type:"):
                ctype = line.split(":", 1)[1].strip().lower().split(";")[0]
        detected = sniff(tmp)
        if not detected:
            os.remove(tmp)
            return idx, None, "not an image (%s)" % (ctype or "unknown")
        if detected != ext:
            newtmp = tmp.replace(ext, detected)
            if os.path.exists(newtmp):
                os.remove(newtmp)
            os.rename(tmp, newtmp)
            tmp = newtmp
            ext = detected
        w, h = dimensions(tmp)
        size = os.path.getsize(tmp)
        if size < 3000 or (w and h and (w < 320 or h < 180)):
            os.remove(tmp)
            return idx, None, "too small (%sx%s, %sB)" % (w, h, size)
        final = os.path.join(out_dir, "%02d%s" % (idx, ext))
        if os.path.exists(final):
            os.remove(final)
        os.rename(tmp, final)
        return idx, {"file": os.path.basename(final), "src": u,
                     "width": w, "height": h, "bytes": size}, ""
    except Exception as e:
        if os.path.exists(tmp):
            os.remove(tmp)
        return idx, None, str(e)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("url")
    ap.add_argument("--work-dir", default="")
    ap.add_argument("--selector", default="", help="force content container, e.g. .post-body")
    ap.add_argument("--max-images", type=int, default=60)
    ap.add_argument("--no-cover", action="store_true")
    args = ap.parse_args()

    url = args.url.strip()
    parsed = urllib.parse.urlparse(url)
    if not parsed.scheme:
        url = "https://" + url
        parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise SystemExit("unsupported URL scheme: " + parsed.scheme)

    slug = re.sub(r"[^a-z0-9]+", "-", (parsed.path or parsed.netloc).lower()).strip("-")[:48] or "page"
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    wd = args.work_dir or os.path.join("/tmp", "webpage-zh-package", "%s-%s" % (slug, stamp))
    os.makedirs(os.path.join(wd, "images"), exist_ok=True)

    page_path = os.path.join(wd, "page.html")
    r = subprocess.run([*CURL_HTTP, "-s", "--compressed", "--max-time", "90",
                        "-A", UA, "-e", parsed.scheme + "://" + parsed.netloc + "/",
                        "-w", "%{http_code} %{url_effective}", url, "-o", page_path],
                       capture_output=True, text=True, timeout=100)
    status = (r.stdout or "").strip().split(" ") or [""]
    if r.returncode != 0:
        raise SystemExit("failed to fetch page (curl rc=%s)" % r.returncode)
    if not status[0].startswith("2"):
        raise SystemExit("failed to fetch page: HTTP " + status[0])
    if not os.path.exists(page_path) or os.path.getsize(page_path) < 500:
        raise SystemExit("failed to fetch page: empty or incomplete response")
    effective = status[1] if len(status) > 1 else url
    raw = open(page_path, "rb").read()
    for enc in ("utf-8", "gb18030", "latin-1"):
        try:
            source = raw.decode(enc)
            break
        except UnicodeDecodeError:
            continue

    tree = Tree()
    tree.feed(source)
    base = effective

    # Title
    title = ""
    for n in tree.nodes:
        if n.tag == "meta" and n.attrs.get("property", "").lower() == "og:title":
            title = n.attrs.get("content", "")
            if title:
                break
    if not title:
        for n in tree.nodes:
            if n.tag == "h1":
                title = node_text(n)
                if title:
                    break
    if not title:
        m = re.search(r"<title[^>]*>(.*?)</title>", source, re.S | re.I)
        title = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", m.group(1))).strip() if m else parsed.netloc
    title = html_lib.unescape(title).strip()

    container = pick_container(tree, args.selector or None)
    log("container: <%s class=%r id=%r>" % (container.tag, " ".join(container.cls()), container.ident()))

    imgs = collect_images(container, base)[:args.max_images]
    log("candidate images:", len(imgs))

    tasks = [(i, u, os.path.join(wd, "images"), base, UA)
             for i, (u, _node) in enumerate(imgs, 1)]
    results = {}
    warnings = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
        for idx, meta, err in ex.map(download_one, tasks):
            if meta:
                results[idx] = meta
            else:
                warnings.append("image %02d skipped: %s (%s)" % (idx, err, imgs[idx - 1][0]))

    # Renumber sequentially so the delivered set has no gaps.
    image_files = {}
    for i in sorted(results):
        m = results[i]
        old = os.path.join(wd, "images", m["file"])
        ext = os.path.splitext(m["file"])[1]
        newname = "%02d%s" % (len(image_files) + 1, ext)
        newpath = os.path.join(wd, "images", newname)
        if old != newpath:
            os.rename(old, newpath)
            m["file"] = newname
        image_files[imgs[i - 1][1]] = m
        m["index"] = len(image_files)

    # Cover image from og:image / twitter:image
    cover_file = None
    if not args.no_cover:
        cover_url = ""
        for n in tree.nodes:
            if n.tag == "meta" and (n.attrs.get("property", "").lower() == "og:image"
                                    or n.attrs.get("name", "").lower() == "twitter:image"):
                cover_url = abs_url(n.attrs.get("content", ""), base)
                if cover_url:
                    break
        if cover_url and re.sub(r"[?#].*$", "", cover_url) not in {
                re.sub(r"[?#].*$", "", m["src"]) for m in image_files.values()}:
            t = (0, cover_url, os.path.join(wd, "images"), base, UA)
            _, meta, err = download_one(t)
            if meta:
                old = os.path.join(wd, "images", meta["file"])
                newpath = os.path.join(wd, "images", "00_cover" + os.path.splitext(meta["file"])[1])
                if old != newpath:
                    os.rename(old, newpath)
                cover_file = os.path.basename(newpath)
                meta["file"] = cover_file
                meta["src"] = cover_url
                meta["index"] = 0
                results[0] = meta
            else:
                warnings.append("cover skipped: " + err)

    blocks = build_blocks(container, image_files, cover_file)
    ordered = [dict(results[k], alt="") for k in sorted(results)]
    for b in blocks:
        if b.get("type") in ("image", "cover"):
            for m in ordered:
                if m["file"] == b["file"]:
                    m["alt"] = b.get("alt", "")
                    break

    extra = surrounding_text(container)
    content = {
        "source_url": url,
        "effective_url": effective,
        "site": parsed.netloc,
        "title": title,
        "fetched_at": datetime.datetime.now().isoformat(timespec="seconds"),
        "extra_text": extra,
        "cover": cover_file,
        "blocks": blocks,
        "images": ordered,
        "warnings": warnings,
        "container": {"tag": container.tag, "class": " ".join(container.cls()),
                      "id": container.ident()},
    }
    with open(os.path.join(wd, "content.json"), "w", encoding="utf-8") as f:
        json.dump(content, f, ensure_ascii=False, indent=2)

    lines = ["# 原文提取：%s" % title, "", "来源：%s" % effective,
             "抓取时间：%s" % content["fetched_at"], "",
             "## 正文（按网页顺序）", ""]
    for b in blocks:
        if b["type"] == "text":
            lines.append(b["text"])
            lines.append("")
        elif b["type"] in ("image", "cover"):
            lines.append("[[图片 %s | 原 alt: %s]]" % (b["file"], b.get("alt") or "（空）"))
            lines.append("")
    lines += ["## 图片清单", ""]
    for m in ordered:
        lines.append("- %s  %sx%s  %s KB  %s" %
                     (m["file"], m.get("width"), m.get("height"),
                      round(m.get("bytes", 0) / 1024), m["src"]))
    if extra:
        lines += ["", "## 周边文字（项目参数、署名等；含少量导航噪声，仅供补充信息，不作正文翻译）", "", extra]
    if warnings:
        lines += ["", "## 抓取警告", ""] + ["- " + w for w in warnings]
    with open(os.path.join(wd, "content_preview.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")

    print(json.dumps({"work_dir": wd, "title": title,
                      "text_blocks": sum(1 for b in blocks if b["type"] == "text"),
                      "images": len(ordered), "cover": cover_file,
                      "warnings": warnings,
                      "container": content["container"]}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
