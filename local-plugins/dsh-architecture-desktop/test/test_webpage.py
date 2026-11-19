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
            '<img src="facade.png" alt="Facade"></article></html>'
        )
        (site / "index.html").write_text(page, encoding="utf-8")
        (site / "facade.png").write_bytes(image)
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
