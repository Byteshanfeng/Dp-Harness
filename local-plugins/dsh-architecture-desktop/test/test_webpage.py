"""Run real scraper and packager commands against isolated loopback content."""
import functools
import hashlib
import http.server
import json
from pathlib import Path
import random
import struct
import subprocess
import sys
import tempfile
import threading
import unittest
import zipfile
import zlib

SCRIPTS = Path(__file__).resolve().parents[1] / "skills/webpage-zh-package/scripts"


def png():
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    pixels = random.Random(1).randbytes(400 * 250 * 3)
    rows = b"".join(b"\0" + pixels[y * 1200:(y + 1) * 1200] for y in range(250))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 400, 250, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


class WebpageTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="dsh-webpage-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.work = self.root / "work with spaces"
        self.output = self.root / "中文成果"

    def command(self, script, *arguments):
        return subprocess.run([sys.executable, str(SCRIPTS / script), *map(str, arguments)], capture_output=True, text=True, timeout=60)

    def fixture(self):
        self.work.mkdir()
        (self.work / "images").mkdir()
        (self.work / "images/01.png").write_bytes(png())
        content = {"title": "Original", "site": "example.test", "source_url": "https://example.test/page", "blocks": [
            {"type": "text", "text": "Original paragraph."}, {"type": "image", "file": "01.png"}],
            "images": [{"file": "01.png", "width": 400, "height": 250}]}
        (self.work / "content.json").write_text(json.dumps(content), encoding="utf-8")
        self.translation(["中文译文 <script>不执行</script>"])

    def translation(self, paragraphs):
        (self.work / "translated.json").write_text(json.dumps({"title_zh": "中文标题", "paragraphs": paragraphs}), encoding="utf-8")

    def build(self):
        return self.command("build_package.py", self.work, "--out", self.output, "--name", "资料包")

    def test_note_share_keeps_short_paragraphs_and_only_the_requested_album(self):
        from unittest.mock import patch
        import runpy
        scraper = runpy.run_path(str(SCRIPTS / "scrape_page.py"))
        key = "0123456789abcdef01234567"
        note_url = "https://www.xiaohongshu.com/explore/" + key
        album = [{"urlDefault": "https://example.test/second"}, {"urlDefault": "https://example.test/first"}]
        body = {"noteId": key, "title": "蛋糕", "desc": "好吃！\n\n一起吃 #甜点[话题]#", "user": {"nickname": "作者"}, "imageList": album}
        data = {"note": {"noteDetailMap": {"other": {"note": {"desc": "推荐"}}, key: {"note": body}}}}
        source = "<html>" + " " * 500 + "<script>window.__INITIAL_STATE__=" + json.dumps(data) + ";</script></html>"
        def curl(args, **kwargs):
            self.assertIn("Mobile", args[args.index("-A") + 1])
            target = Path(args[args.index("-o") + 1])
            if "-w" in args:
                target.write_text(source)
                return subprocess.CompletedProcess(args, 0, "200 " + note_url)
            target.write_bytes(picture)
            return subprocess.CompletedProcess(args, 0, b"Content-Type: image/png")
        picture = png()
        with patch("subprocess.run", side_effect=curl), patch.object(sys, "argv", ["scrape", "https://xhslink.com/a/example", "--work-dir", str(self.work)]):
            scraper["main"]()
        content = json.loads((self.work / "content.json").read_text())
        self.assertEqual(content["title"], "蛋糕")
        self.assertEqual(content["extra_text"], "作者：作者")
        self.assertEqual([b["text"] for b in content["blocks"] if b["type"] == "text"], ["好吃！", "一起吃 #甜点"])
        self.assertEqual([m["src"] for m in content["images"]], [m["urlDefault"] for m in album])
        self.translation(["好吃！", "一起吃 #甜点"])
        result = self.build()
        self.assertEqual(result.returncode, 0, result.stderr)
        built = json.loads(result.stdout)
        md = Path(built["markdown"]).read_text(encoding="utf-8")
        self.assertNotIn("---\n\n---", md)
        self.assertNotIn("交付物中的中文图注", md)
        with zipfile.ZipFile(built["zip"]) as archive:
            self.assertEqual(sum(name.endswith(".png") for name in archive.namelist()), 2)
        for requested, effective in [(key, "https://www.xiaohongshu.com/login"), ("0"*24, note_url)]:
            with self.assertRaises(SystemExit) as error:
                scraper["note_content"](source, scraper["Tree"](), requested, effective)
            self.assertEqual(error.exception.code, 42)

    def test_mobile_share_matches_note_id_and_upgrades_album_links(self):
        import runpy
        scraper = runpy.run_path(str(SCRIPTS / "scrape_page.py"))
        key = "0123456789abcdef01234567"
        link = "https://www.xiaohongshu.com/discovery/item/" + key
        original = "http://sns-webpic-qc.xhscdn.com/album/photo?size=2"
        note = {"noteId": key, "desc": "分享正文", "user": {"nickName": "作者"},
                "imageList": [{"url": original}, {"url": original.replace("http:", "https:")}]}
        def page():
            state = {"noteData": {"data": {"noteData": note}}}
            return "<script>window.__INITIAL_STATE__=" + json.dumps(state) + ";</script>"
        result = scraper["note_content"](page(), scraper["Tree"](), key, link)
        self.assertEqual(result, note)
        self.assertEqual([u for u, _ in scraper["note_images"](result, link)],
                         [original.replace("http:", "https:")])
        note["noteId"] = "0" * 24
        with self.assertRaises(SystemExit) as error:
            scraper["note_content"](page(), scraper["Tree"](), key, link)
        self.assertEqual(error.exception.code, 42)

    def test_share_text_yields_its_single_note_link(self):
        import runpy
        scraper = runpy.run_path(str(SCRIPTS / "scrape_page.py"))
        link = "https://www.xiaohongshu.com/discovery/item/0123456789abcdef01234567?source=webshare&xsec_token=AB4R-x_y=&xsec_source=pc_share"
        share = "15 【上班了想辞职 - skylii | 小红书 - 你的生活兴趣社区】 😆 mEzBaVv2Z1ispp1 😆 " + link
        self.assertEqual(scraper["share_address"](share), link)
        self.assertEqual(scraper["share_address"]("复制打开 " + link + "，"), link)
        self.assertEqual(scraper["share_address"]("  https://example.test/page  "), "https://example.test/page")
        for rejected in ["分享 https://xhslink.com/a/one https://xhslink.com/a/two", "看看 https://example.test/page", "没有链接 的文字"]:
            with self.assertRaises(SystemExit) as error:
                scraper["share_address"](rejected)
            self.assertIsInstance(error.exception.code, str)
        result = self.command("prepare_page.py", "分享 https://xhslink.com/a/one https://xhslink.com/a/two", "--work-root", self.work)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("single note link", result.stderr)
        self.assertFalse(self.work.exists() and any(self.work.iterdir()))

    def test_app_only_mobile_redirect_falls_back_to_desktop_note_store(self):
        from unittest.mock import patch
        import runpy
        scraper = runpy.run_path(str(SCRIPTS / "scrape_page.py"))
        key = "0123456789abcdef01234567"
        note_url = "https://www.xiaohongshu.com/discovery/item/" + key
        redirect = "https://www.xiaohongshu.com/404/sec_example"
        mobile_page = "<html>" + " " * 500 + '<div class="desc">当前内容仅支持在小红书 APP 内查看</div></html>'
        body = {"noteId": key, "title": "桌面回退", "desc": "成功提取", "user": {"nickname": "作者"},
                "imageList": [{"urlDefault": "https://example.test/photo"}]}
        desktop_page = "<html>" + " " * 500 + "<script>window.__INITIAL_STATE__=" + json.dumps(
            {"note": {"noteDetailMap": {key: {"note": body}}}}
        ) + ";</script></html>"
        picture = png()
        calls = []
        def curl(args, **kwargs):
            target = Path(args[args.index("-o") + 1])
            if "-w" in args:
                ua = args[args.index("-A") + 1]
                calls.append(ua)
                if "Mobile" in ua:
                    target.write_text(mobile_page)
                    return subprocess.CompletedProcess(args, 0, "200 " + redirect)
                self.assertIn("Accept-Encoding: gzip, deflate, br", args)
                target.write_text(desktop_page)
                return subprocess.CompletedProcess(args, 0, "200 " + note_url)
            target.write_bytes(picture)
            return subprocess.CompletedProcess(args, 0, b"Content-Type: image/png")
        with patch("subprocess.run", side_effect=curl), patch.dict(scraper["main"].__globals__, {"xhs_guest_cookie": lambda refresh=False: ""}), patch.object(sys, "argv", ["scrape", note_url, "--work-dir", str(self.work)]):
            scraper["main"]()
        self.assertEqual(len(calls), 2)
        content = json.loads((self.work / "content.json").read_text())
        self.assertEqual(content["title"], "桌面回退")
        self.assertEqual(content["xiaohongshu_note_id"], key)

    def test_app_only_desktop_redirect_falls_back_to_anonymous_guest_cookie(self):
        from unittest.mock import patch
        import runpy
        scraper = runpy.run_path(str(SCRIPTS / "scrape_page.py"))
        key = "0123456789abcdef01234567"
        note_url = "https://www.xiaohongshu.com/discovery/item/" + key
        redirect = "https://www.xiaohongshu.com/404/sec_example"
        mobile_page = "<html>" + " " * 500 + '<div class="desc">当前内容仅支持在小红书 APP 内查看</div></html>'
        empty_desktop = "<html>" + " " * 500 + "<title>小红书 - 你访问的页面不见了</title></html>"
        body = {"noteId": key, "title": "访客凭证回退", "desc": "成功提取", "user": {"nickname": "作者"},
                "imageList": [{"urlDefault": "https://example.test/photo"}]}
        guest_desktop = "<html>" + " " * 500 + "<script>window.__INITIAL_STATE__=" + json.dumps(
            {"note": {"noteDetailMap": {key: {"note": body}}}}
        ) + ";</script></html>"
        picture = png()
        def curl(args, **kwargs):
            target = Path(args[args.index("-o") + 1])
            if "-w" in args:
                ua = args[args.index("-A") + 1]
                if "Mobile" in ua:
                    target.write_text(mobile_page)
                    return subprocess.CompletedProcess(args, 0, "200 " + redirect)
                if "-b" in args:
                    self.assertEqual(args[args.index("-b") + 1], "web_session=guest123")
                    target.write_text(guest_desktop)
                    return subprocess.CompletedProcess(args, 0, "200 " + note_url)
                target.write_text(empty_desktop)
                return subprocess.CompletedProcess(args, 0, "200 https://www.xiaohongshu.com/404?errorCode=-510001")
            target.write_bytes(picture)
            return subprocess.CompletedProcess(args, 0, b"Content-Type: image/png")
        with patch("subprocess.run", side_effect=curl), patch.dict(scraper["main"].__globals__, {"xhs_guest_cookie": lambda refresh=False: "web_session=guest123"}), patch.object(sys, "argv", ["scrape", note_url, "--work-dir", str(self.work)]):
            scraper["main"]()
        content = json.loads((self.work / "content.json").read_text())
        self.assertEqual(content["title"], "访客凭证回退")

    def test_video_note_downloads_mp4_and_renders_video_player(self):
        from unittest.mock import patch
        import runpy
        scraper = runpy.run_path(str(SCRIPTS / "scrape_page.py"))
        key = "0123456789abcdef01234567"
        note_url = "https://www.xiaohongshu.com/explore/" + key
        stream_url = "http://sns-video-v6.xhscdn.com/stream/110/258/clip.mp4?sign=abc"
        cover_url = "https://sns-webpic-qc.xhscdn.com/cover.jpg"
        body = {
            "noteId": key, "type": "video", "title": "",
            "desc": "小猫打哈欠太可爱了\n#萌宠[话题]#",
            "user": {"nickname": "铲屎官"},
            "imageList": [{"urlDefault": cover_url}],
            "video": {"media": {"stream": {"h264": [{"masterUrl": stream_url}]}}},
        }
        source = "<html>" + " " * 500 + "<script>window.__INITIAL_STATE__=" + json.dumps(
            {"note": {"noteDetailMap": {key: {"note": body}}}}
        ) + ";</script></html>"
        mp4_bytes = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom" + b"\x00" * 4000
        picture = png()
        def curl(args, **kwargs):
            target = Path(args[args.index("-o") + 1])
            if "-w" in args:
                target.write_text(source)
                return subprocess.CompletedProcess(args, 0, "200 " + note_url)
            url_arg = args[args.index("-o") - 1]
            if ".mp4" in url_arg:
                self.assertTrue(url_arg.startswith("https://"))
                target.write_bytes(mp4_bytes)
                return subprocess.CompletedProcess(args, 0, b"Content-Type: video/mp4")
            target.write_bytes(picture)
            return subprocess.CompletedProcess(args, 0, b"Content-Type: image/png")
        with patch("subprocess.run", side_effect=curl), patch.object(sys, "argv", ["scrape", note_url, "--work-dir", str(self.work)]):
            scraper["main"]()
        content = json.loads((self.work / "content.json").read_text())
        self.assertEqual(content["title"], "小猫打哈欠太可爱了")
        self.assertEqual([m["file"] for m in content["images"]], ["01.mp4", "02.png"])
        self.translation(["小猫打哈欠太可爱了", "#萌宠"])
        built = self.build()
        self.assertEqual(built.returncode, 0, built.stderr)
        data = json.loads(built.stdout)
        html_doc = Path(data["html"]).read_text(encoding="utf-8")
        md_doc = Path(data["markdown"]).read_text(encoding="utf-8")
        self.assertIn('<video src="images/01.mp4" controls', html_doc)
        self.assertIn('<video src="images/01.mp4" controls', md_doc)

    def test_app_only_notice_on_note_or_redirect(self):
        import runpy
        scraper = runpy.run_path(str(SCRIPTS / "scrape_page.py"))
        key = "0123456789abcdef01234567"
        source = '<div class="desc">当前内容仅支持在小红书 APP 内查看</div>'
        tree = scraper["Tree"]()
        tree.feed(source)
        for path in ("/explore/" + key, "/404/sec_example"):
            with self.assertRaises(SystemExit) as error:
                scraper["note_content"](source, tree, key, "https://www.xiaohongshu.com" + path)
            self.assertEqual(error.exception.code, 43)

    def test_login_and_security_redirects_report_restricted_notes(self):
        import contextlib
        import io
        import runpy
        scraper = runpy.run_path(str(SCRIPTS / "scrape_page.py"))
        key = "0123456789abcdef01234567"
        cases = [("https://www.xiaohongshu.com/login?redirectPath=x", "登录或安全验证"),
                 ("https://www.xiaohongshu.com/404/sec_KXaU?source=xhs_sec_server", "登录或安全验证"),
                 ("https://www.xiaohongshu.com/explore/" + key, "未获取到小红书笔记")]
        for effective, message in cases:
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr), self.assertRaises(SystemExit) as error:
                scraper["note_content"]("<html></html>", scraper["Tree"](), key, effective)
            self.assertEqual(error.exception.code, 42)
            self.assertIn(message, stderr.getvalue())

    def test_scrapes_images_and_builds_an_offline_archive(self):
        site = self.root / "site"
        site.mkdir()
        image = png()
        (site / "photo.png").write_bytes(image)
        paragraph = "A courtyard house uses daylight and a garden to connect its rooms. " * 5
        page = (
            f'<html><title>Courtyard</title><article><p>{paragraph}</p>'
            '<img src="missing.png"><img src="site-icon.png">'
            '<p>Courtyard image follows this caption.</p><img src="photo.png" alt="Courtyard">'
            '<p>A separate view of the facade follows.</p><img src="photo.png">'
            '<img src="facade.png" alt="Facade">'
            '<section class="swiper related_swiper"><a href="/other"><p>Another project.</p>'
            '<img src="other.png"></a></section></article></html>'
        )
        (site / "index.html").write_text(page, encoding="utf-8")
        (site / "facade.png").write_bytes(image)
        (site / "other.png").write_bytes(image)
        handler = functools.partial(Handler, directory=str(site))
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        url = "http://127.0.0.1:%d/index.html" % server.server_port
        scraped = self.command("scrape_page.py", url, "--work-dir", self.work, "--selector", "article")
        self.assertEqual(scraped.returncode, 0, scraped.stderr)
        content = json.loads((self.work / "content.json").read_text(encoding="utf-8"))
        self.assertEqual(len(content["images"]), 2)
        self.assertEqual([b.get("alt", b.get("text")) for b in content["blocks"]], [
            paragraph.strip(), "Courtyard image follows this caption.", "Courtyard",
            "A separate view of the facade follows.", "Facade"])
        self.assertEqual((self.work / "images/01.png").read_bytes(), image)
        self.translation(["庭院住宅采用自然光。" for b in content["blocks"] if b["type"] == "text"])
        built = self.build()
        self.assertEqual(built.returncode, 0, built.stderr)
        result = json.loads(built.stdout)
        self.assertEqual(result["missing_image_refs"], [])
        self.assertIn("庭院住宅采用自然光。", Path(result["html"]).read_text(encoding="utf-8"))
        with zipfile.ZipFile(result["zip"]) as archive:
            self.assertEqual(archive.getinfo("资料包/images/01.png").compress_type, zipfile.ZIP_STORED)
            self.assertEqual(archive.getinfo("资料包/index.html").compress_type, zipfile.ZIP_DEFLATED)
            self.assertEqual(archive.read("资料包/images/01.png"), image)
            self.assertIn("资料包/中文介绍.md", archive.namelist())

    def test_fetch_policy_only_allows_web_urls_for_resources_and_redirects(self):
        import runpy
        scraper = runpy.run_path(str(SCRIPTS / "scrape_page.py"))
        base = "https://example.test/article/"
        for candidate in ["file:///placeholder", "ftp://example.test/photo.png", "data:image/png,123"]:
            self.assertEqual(scraper["abs_url"](candidate, base), "")
        self.assertEqual(scraper["abs_url"]("photo.png", base), base + "photo.png")
        for option in ("--proto", "--proto-redir"):
            command = scraper["CURL_HTTP"]
            self.assertEqual(command[command.index(option) + 1], "=http,https")

    def test_rejects_http_error_pages_without_producing_content(self):
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=str(self.root)))
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        result = self.command("scrape_page.py", "http://127.0.0.1:%d/missing" % server.server_port, "--work-dir", self.work)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("HTTP 404", result.stderr)
        self.assertFalse((self.work / "content.json").exists())

    def test_body_labels_follow_the_delivered_paragraphs_in_both_formats(self):
        self.fixture()
        path = self.work / "content.json"
        content = json.loads(path.read_text())
        for source, delivered, heading, appendix in [
            (["庭院里有一棵树。"], ["庭院里有一棵树。"], "正文（原文）", False),
            (["A courtyard."], ["一座庭院。"], "正文（中文译文）", True),
            (["庭院。", "A garden."], ["庭院。", "一座花园。"], "正文（原文与译文）", True),
            ([], [], "正文", False),
        ]:
            with self.subTest(heading=heading):
                content["blocks"] = [{"type": "text", "text": text} for text in source]
                path.write_text(json.dumps(content))
                self.translation(delivered)
                result = self.build()
                self.assertEqual(result.returncode, 0, result.stderr)
                data = json.loads(result.stdout)
                self.assertIn("<h2>" + heading + "</h2>", Path(data["html"]).read_text())
                md = Path(data["markdown"]).read_text()
                self.assertIn("## " + heading + "\n", md)
                self.assertEqual("## 附：原文" in md, appendix)

    def test_rejects_a_translation_that_drops_a_paragraph(self):
        self.fixture()
        self.translation([])
        result = self.build()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Translate every text block", result.stderr)
        self.assertFalse(self.output.exists())

    def test_rejects_a_missing_image_before_creating_deliverables(self):
        self.fixture()
        (self.work / "images/01.png").unlink()
        result = self.build()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("missing or linked image", result.stderr)
        self.assertFalse(self.output.exists())

    def test_rejects_image_paths_outside_the_scrape_directory(self):
        self.fixture()
        path = self.work / "content.json"
        content = json.loads(path.read_text(encoding="utf-8"))
        content["blocks"][1]["file"] = "../outside.png"
        path.write_text(json.dumps(content), encoding="utf-8")
        result = self.build()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("invalid image filename", result.stderr)
        self.assertFalse(self.output.exists())

    def test_rejects_translation_values_that_are_not_text(self):
        self.fixture()
        self.translation([{"text": "incorrect field"}])
        result = self.build()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("paragraphs must contain strings", result.stderr)
        self.assertFalse(self.output.exists())

    def test_preserves_an_existing_unarchived_directory(self):
        self.fixture()
        directory = self.output / "资料包"
        directory.mkdir(parents=True)
        marker = directory / "existing.txt"
        marker.write_text("earlier delivery", encoding="utf-8")
        result = self.build()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(Path(json.loads(result.stdout)["folder"]).name, "资料包-2")
        self.assertEqual(marker.read_text(encoding="utf-8"), "earlier delivery")

    def test_keeps_existing_zip_and_escapes_translated_markup(self):
        self.fixture()
        self.output.mkdir()
        old_zip = self.output / "资料包.zip"
        old_zip.write_bytes(b"existing delivery")
        result = self.build()
        self.assertEqual(result.returncode, 0, result.stderr)
        data = json.loads(result.stdout)
        self.assertEqual(Path(data["folder"]).name, "资料包-2")
        self.assertEqual(old_zip.read_bytes(), b"existing delivery")
        self.assertIn("&lt;script&gt;", Path(data["html"]).read_text(encoding="utf-8"))
        self.assertNotIn("<script>", Path(data["html"]).read_text(encoding="utf-8"))

    def test_markdown_embeds_local_images_and_preserves_caption_attribution(self):
        self.fixture()
        translation = {
            "title_zh": "中文标题",
            "paragraphs": ["中文译文"],
            "captions": {"01.png": "原文图注 [庭院]"},
            "notes": ["图注译自原网页，不含画面推测。"],
        }
        (self.work / "translated.json").write_text(json.dumps(translation), encoding="utf-8")
        result = self.build()
        self.assertEqual(result.returncode, 0, result.stderr)
        data = json.loads(result.stdout)
        markdown = Path(data["markdown"]).read_text(encoding="utf-8")
        self.assertIn(r"![原文图注 \[庭院\]](images/01.png)", markdown)
        self.assertNotIn("[[图片", markdown)
        self.assertNotIn("原站图片大多无图注", markdown)
        self.assertIn("图注译自原网页，不含画面推测。", markdown)
        with zipfile.ZipFile(data["zip"]) as archive:
            self.assertEqual(archive.read("资料包/中文介绍.md"), Path(data["markdown"]).read_bytes())

    def test_prepares_one_translation_input_and_resumes_without_network(self):
        site = self.root / "site"
        site.mkdir()
        image = png()
        (site / "photo.png").write_bytes(image)
        paragraph = "A courtyard house connects its rooms through a garden. " * 8
        (site / "index.html").write_text('<article><h1>Courtyard house</h1><p>' + paragraph + '</p><img src="photo.png" alt="Garden"></article>', encoding="utf-8")
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=str(site)))
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        url = "http://127.0.0.1:%d/index.html" % server.server_port
        cache = self.root / "task checkpoint"
        prepared = self.command("prepare_page.py", url, "--work-root", cache)
        self.assertEqual(prepared.returncode, 0, prepared.stderr)
        packet = json.loads(prepared.stdout)
        work = Path(packet["work_dir"])
        content = json.loads((work / "content.json").read_text(encoding="utf-8"))
        self.assertEqual(packet["source"]["blocks"], [{k: v for k, v in b.items() if k != "src"} for b in content["blocks"]])
        self.assertFalse(packet["translation_reused"])
        self.assertEqual(packet["source_sha256"], hashlib.sha256((work / "content.json").read_bytes()).hexdigest())
        (work / "translated.json").write_text(json.dumps({"source_sha256": packet["source_sha256"], "title_zh": "庭院住宅", "paragraphs": ["庭院连通房间。" for b in content["blocks"] if b["type"] == "text"]}), encoding="utf-8")
        server.shutdown()
        server.server_close()
        thread.join()
        resumed = self.command("prepare_page.py", url, "--work-root", cache)
        self.assertEqual(resumed.returncode, 0, resumed.stderr)
        ready = json.loads(resumed.stdout)
        self.assertTrue(ready["scrape_reused"])
        self.assertTrue(ready["translation_reused"])
        self.assertEqual(ready["work_dir"], str(work))
        self.assertNotIn("source", ready)
        result = self.command("build_package.py", work, "--out", self.output)
        self.assertEqual(result.returncode, 0, result.stderr)
        with zipfile.ZipFile(json.loads(result.stdout)["zip"]) as archive:
            self.assertEqual(archive.read("庭院住宅_中文资料包/images/01.png"), image)
        translation = json.loads((work / "translated.json").read_text(encoding="utf-8"))
        translation["source_sha256"] = "different content"
        (work / "translated.json").write_text(json.dumps(translation), encoding="utf-8")
        stale = self.command("prepare_page.py", url, "--work-root", cache)
        self.assertEqual(stale.returncode, 0, stale.stderr)
        self.assertFalse(json.loads(stale.stdout)["translation_reused"])
        (work / "images/01.png").write_bytes(b"damaged")
        damaged = self.command("prepare_page.py", url, "--work-root", cache)
        self.assertNotEqual(damaged.returncode, 0)
        self.assertIn("--refresh", damaged.stderr)
        self.assertEqual((work / "images/01.png").read_bytes(), b"damaged")

    def test_rejects_a_translation_bound_to_other_source_bytes(self):
        self.fixture()
        path = self.work / "translated.json"
        tr = json.loads(path.read_text(encoding="utf-8"))
        tr["source_sha256"] = "stale source"
        path.write_text(json.dumps(tr), encoding="utf-8")
        result = self.build()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("source_sha256", result.stderr)
        self.assertFalse(self.output.exists())


if __name__ == "__main__":
    unittest.main()
