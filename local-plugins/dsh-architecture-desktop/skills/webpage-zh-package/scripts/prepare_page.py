#!/usr/bin/env python3
"""Prepare complete model input and retain verified captures for same-task retries."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

from build_package import validate_translation
from scrape_page import XHS_APP_ONLY, XHS_UNAVAILABLE, note_address, share_address


def digest(path):
    """Hash regular capture files without following symbolic links."""
    if path.is_symlink() or not path.is_file():
        raise ValueError("missing or linked capture file: " + str(path))
    with path.open("rb") as source:
        checksum = hashlib.sha256()
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            checksum.update(chunk)
    return checksum.hexdigest()


def capture_files(work, content):
    """Return hashes for the source JSON and every captured image."""
    if work.is_symlink() or (work / "images").is_symlink():
        raise ValueError("linked capture directory")
    if not isinstance(content, dict) or not isinstance(content.get("blocks"), list):
        raise ValueError("invalid captured content")
    names = {image["file"] for image in content["images"]}
    names.update(b["file"] for b in content["blocks"] if b["type"] in ("image", "cover"))
    if content.get("cover"):
        names.add(content["cover"])
    if any(not isinstance(name, str) or not name or "/" in name or "\\" in name or name in (".", "..") for name in names):
        raise ValueError("invalid captured image filename")
    files = {"content.json": digest(work / "content.json")}
    files.update({"images/" + name: digest(work / "images" / name) for name in sorted(names)})
    return files


def read_checkpoint(root, options):
    """Restore only an intact capture for these exact extraction options."""
    path = root / "checkpoint.json"
    if not path.exists() and not path.is_symlink():
        return None
    try:
        digest(path)
        state = json.loads(path.read_text(encoding="utf-8"))
        if state["version"] != 1 or state["options"] != options:
            raise ValueError("capture options changed")
        name = state["directory"]
        if not isinstance(name, str) or not name.startswith("capture-") or Path(name).name != name or "\\" in name:
            raise ValueError("invalid capture directory")
        work = root / name
        if work.is_symlink():
            raise ValueError("linked capture directory")
        digest(work / "content.json")
        content = json.loads((work / "content.json").read_text(encoding="utf-8"))
        files = capture_files(work, content)
        if files != state["files"] or content["source_url"] != options["url"]:
            raise ValueError("capture bytes changed")
        if note_address(options["url"]) and not content.get("xiaohongshu_note_id"):
            return None
        return work, content, files
    except (OSError, ValueError, KeyError, TypeError) as error:
        raise ValueError("Checkpoint cannot be reused; run with --refresh to keep it and fetch a new capture: " + str(error)) from error


def prepare(args):
    """Fetch once, publish a checksum checkpoint, and emit one translation packet."""
    root = Path(args.work_root).absolute()
    root.mkdir(parents=True, exist_ok=True)
    if root.is_symlink():
        raise ValueError("linked checkpoint directory")
    args.url = share_address(args.url)
    options = {"url": args.url, "selector": args.selector, "max_images": args.max_images, "no_cover": args.no_cover}
    cached = None if args.refresh else read_checkpoint(root, options)
    if cached:
        work, content, files = cached
    else:
        work = Path(tempfile.mkdtemp(prefix="capture-", dir=root))
        command = [sys.executable, str(Path(__file__).with_name("scrape_page.py")), args.url,
                   "--work-dir", str(work), "--max-images", str(args.max_images)]
        if args.selector:
            command += ["--selector", args.selector]
        if args.no_cover:
            command += ["--no-cover"]
        # The Harness shell owns this process tree's timeout and cancellation.
        result = subprocess.run(command, stdout=sys.stderr, stderr=sys.stderr)
        if result.returncode in (XHS_UNAVAILABLE, XHS_APP_ONLY):
            raise SystemExit(result.returncode)
        if result.returncode:
            raise ValueError("Scraping failed; no checkpoint was published")
        content = json.loads((work / "content.json").read_text(encoding="utf-8"))
        files = capture_files(work, content)
        state = {"version": 1, "options": options, "directory": work.name, "files": files}
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=root, delete=False) as output:
            temporary = Path(output.name)
            json.dump(state, output, ensure_ascii=False)
        try:
            os.replace(temporary, root / "checkpoint.json")
        finally:
            temporary.unlink(missing_ok=True)
    fingerprint = files["content.json"]
    reused, translation_error = False, None
    translation = work / "translated.json"
    if translation.exists() or translation.is_symlink():
        try:
            digest(translation)
            tr = json.loads(translation.read_text(encoding="utf-8"))
            validate_translation(content, tr, fingerprint)
            if tr.get("source_sha256") != fingerprint:
                raise ValueError("translation is not bound to this capture")
            reused = True
        except (OSError, ValueError, KeyError, TypeError) as error:
            translation_error = str(error)
    packet = {"work_dir": str(work), "source_sha256": fingerprint,
              "scrape_reused": cached is not None, "translation_reused": reused,
              "warnings": content["warnings"], "translation_error": translation_error}
    if not reused:
        packet["source"] = {key: content.get(key) for key in ("title", "site", "source_url", "extra_text", "container")}
        packet["source"]["blocks"] = [{key: value for key, value in block.items() if key != "src"} for block in content["blocks"]]
    print(json.dumps(packet, ensure_ascii=False, separators=(",", ":")))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url")
    parser.add_argument("--work-root", required=True)
    parser.add_argument("--selector", default="")
    parser.add_argument("--max-images", type=int, default=60)
    parser.add_argument("--no-cover", action="store_true")
    parser.add_argument("--refresh", action="store_true")
    args = parser.parse_args()
    try:
        prepare(args)
    except (OSError, ValueError, KeyError, TypeError) as error:
        raise SystemExit(str(error)) from error


if __name__ == "__main__":
    main()
