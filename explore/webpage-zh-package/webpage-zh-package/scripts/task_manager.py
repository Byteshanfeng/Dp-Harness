#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Shared task queue for the local console and the WorkBuddy skill.

Data lives at ~/.workbuddy/webpage-zh-console/tasks.json so both the desktop
console and the installed skill always see the same queue.

CLI (all commands print JSON):
  task_manager.py add --url URL --dest DIR [--name NAME]
  task_manager.py add-many --urls-file FILE --dest DIR
  task_manager.py list [--status STATUS]
  task_manager.py next
  task_manager.py update --id ID [--stage S] [--percent N] [--note T]
                         [--status S] [--result DIR] [--zip FILE]
  task_manager.py done --id ID --result DIR [--zip FILE]
  task_manager.py fail --id ID --note TEXT
  task_manager.py clear-done
  task_manager.py instruction
"""

import argparse
import datetime
import json
import os
import sys
import uuid

DATA_DIR = os.path.expanduser("~/.workbuddy/webpage-zh-console")
DATA_FILE = os.path.join(DATA_DIR, "tasks.json")

STAGES = ["排队中", "抓取网页", "下载图片", "翻译正文", "打包交付", "已完成", "失败"]
STAGE_PERCENT = {"排队中": 0, "抓取网页": 15, "下载图片": 35,
                 "翻译正文": 60, "打包交付": 85, "已完成": 100, "失败": 100}
ACTIVE = {"queued", "running"}


def now():
    return datetime.datetime.now().isoformat(timespec="seconds")


def default_data():
    return {"version": 1, "updated": now(), "tasks": []}


def load():
    if not os.path.exists(DATA_FILE):
        return default_data()
    try:
        with open(DATA_FILE, encoding="utf-8") as f:
            d = json.load(f)
        if not isinstance(d, dict) or not isinstance(d.get("tasks"), list):
            return default_data()
        return d
    except Exception:
        return default_data()


def save(d):
    os.makedirs(DATA_DIR, exist_ok=True)
    d["updated"] = now()
    tmp = DATA_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(d, f, ensure_ascii=False, indent=2)
    os.replace(tmp, DATA_FILE)


def find(d, tid):
    for t in d["tasks"]:
        if t["id"] == tid:
            return t
    return None


def log(t, stage, note, percent):
    t.setdefault("log", []).append({"at": now(), "stage": stage,
                                    "note": note or "", "percent": percent})
    t["log"] = t["log"][-40:]


def add_task(url, dest, name=""):
    url = (url or "").strip()
    if not url:
        raise ValueError("empty url")
    if not url.startswith(("http://", "https://")):
        url = "https://" + url
    dest = os.path.abspath(os.path.expanduser(dest or "~/Desktop"))
    d = load()
    for t in d["tasks"]:
        if t["url"] == url and t["status"] in ACTIVE and t["dest"] == dest:
            return {"duplicate": True, "task": t}
    t = {
        "id": uuid.uuid4().hex[:8],
        "url": url,
        "dest": dest,
        "name": (name or "").strip(),
        "status": "queued",
        "stage": "排队中",
        "percent": 0,
        "note": "",
        "result": "",
        "zip": "",
        "work_dir": "",
        "created": now(),
        "updated": now(),
        "log": [],
    }
    log(t, "排队中", "已加入任务队列", 0)
    d["tasks"].append(t)
    save(d)
    return {"duplicate": False, "task": t}


def add_many(urls, dest, name=""):
    out = []
    for u in urls:
        u = u.strip()
        if not u or u.startswith("#"):
            continue
        out.append(add_task(u, dest, name))
    return out


def next_task():
    """Claim the oldest queued task and mark it running."""
    d = load()
    for t in d["tasks"]:
        if t["status"] == "queued":
            t["status"] = "running"
            t["stage"] = "抓取网页"
            t["percent"] = STAGE_PERCENT["抓取网页"]
            t["updated"] = now()
            log(t, "抓取网页", "WorkBuddy 已接管，开始抓取页面", t["percent"])
            save(d)
            return t
    return None


def update(tid, stage=None, percent=None, note=None, status=None,
           result=None, zip_path=None, work_dir=None):
    d = load()
    t = find(d, tid)
    if not t:
        return {"error": "task not found", "id": tid}
    if stage:
        t["stage"] = stage
        if percent is None and stage in STAGE_PERCENT:
            percent = STAGE_PERCENT[stage]
    if percent is not None:
        t["percent"] = max(0, min(100, int(percent)))
    if note is not None:
        t["note"] = note
    if status:
        t["status"] = status
    if result is not None:
        t["result"] = result
    if zip_path is not None:
        t["zip"] = zip_path
    if work_dir is not None:
        t["work_dir"] = work_dir
    t["updated"] = now()
    log(t, t["stage"], note or "", t["percent"])
    save(d)
    return t


def done(tid, result, zip_path=""):
    return update(tid, stage="已完成", percent=100, status="done",
                  note="交付完成", result=result, zip_path=zip_path)


def fail(tid, note):
    return update(tid, stage="失败", status="error", note=note)


def clear_done():
    d = load()
    before = len(d["tasks"])
    d["tasks"] = [t for t in d["tasks"] if t["status"] not in ("done", "error")]
    save(d)
    return {"removed": before - len(d["tasks"]), "remaining": len(d["tasks"])}


def instruction():
    d = load()
    queued = [t for t in d["tasks"] if t["status"] == "queued"]
    running = [t for t in d["tasks"] if t["status"] == "running"]
    if not queued and not running:
        return "控制台当前没有待处理任务。请先在控制台导入链接并加入队列。"
    tm = os.path.join(os.path.dirname(os.path.abspath(__file__)), "task_manager.py")
    dests = sorted({t["dest"] for t in queued + running})
    return (
        "请用 webpage-zh-package 技能按「控制台模式」处理任务队列：\n"
        "1) 反复执行 `python3 %s next` 取出排队任务，直到返回 null；\n"
        "2) 每个任务按 SKILL.md 的流程执行（抓取 → 翻译 → 打包），"
        "保存位置使用任务里的 dest 字段，不要另存到默认桌面；\n"
        "3) 每进入一个阶段执行 `python3 %s update --id <任务id> --stage <阶段> "
        "--note <说明>`（阶段：抓取网页/下载图片/翻译正文/打包交付），"
        "完成后执行 `... done --id <任务id> --result <文件夹> --zip <压缩包>`，"
        "失败则执行 `... fail --id <任务id> --note <原因>`；\n"
        "4) 全部结束后汇报每个任务的成果路径。\n"
        "当前待处理 %d 个、执行中 %d 个；保存位置：%s。"
        % (tm, tm, len(queued), len(running), "、".join(dests))
    )


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("add")
    p.add_argument("--url", required=True)
    p.add_argument("--dest", default="~/Desktop")
    p.add_argument("--name", default="")

    p = sub.add_parser("add-many")
    p.add_argument("--urls-file", required=True)
    p.add_argument("--dest", default="~/Desktop")
    p.add_argument("--name", default="")

    p = sub.add_parser("list")
    p.add_argument("--status", default="")

    p = sub.add_parser("next")

    p = sub.add_parser("update")
    p.add_argument("--id", required=True)
    p.add_argument("--stage", default="")
    p.add_argument("--percent", type=int)
    p.add_argument("--note", default="")
    p.add_argument("--status", default="")
    p.add_argument("--result", default=None)
    p.add_argument("--zip", dest="zip_path", default=None)
    p.add_argument("--work-dir", default=None)

    p = sub.add_parser("done")
    p.add_argument("--id", required=True)
    p.add_argument("--result", required=True)
    p.add_argument("--zip", dest="zip_path", default="")

    p = sub.add_parser("fail")
    p.add_argument("--id", required=True)
    p.add_argument("--note", required=True)

    sub.add_parser("clear-done")
    sub.add_parser("instruction")

    a = ap.parse_args()
    if a.cmd == "add":
        r = add_task(a.url, a.dest, a.name)
    elif a.cmd == "add-many":
        lines = open(a.urls_file, encoding="utf-8").read().splitlines()
        r = {"added": add_many(lines, a.dest, a.name)}
    elif a.cmd == "list":
        d = load()
        ts = [t for t in d["tasks"] if not a.status or t["status"] == a.status]
        r = {"count": len(ts), "tasks": ts, "updated": d["updated"]}
    elif a.cmd == "next":
        r = next_task()
    elif a.cmd == "update":
        r = update(a.id, stage=a.stage or None, percent=a.percent,
                   note=a.note if a.note else None, status=a.status or None,
                   result=a.result, zip_path=a.zip_path, work_dir=a.work_dir)
    elif a.cmd == "done":
        r = done(a.id, a.result, a.zip_path)
    elif a.cmd == "fail":
        r = fail(a.id, a.note)
    elif a.cmd == "clear-done":
        r = clear_done()
    else:
        r = {"instruction": instruction()}
    print(json.dumps(r, ensure_ascii=False, indent=2, default=str))


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print(json.dumps({"error": str(e)}, ensure_ascii=False), file=sys.stderr)
        sys.exit(1)
