#!/usr/bin/env python3
"""Writes corrections to living docs, and refuses to touch records.

start <root> [--changed FILE...]   copy the living docs, list them and the records
apply <run>                        write the corrected copies to the real docs
undo <run>                         put back the text that the run replaced

A run is <root>/.steward/doc-gardner/<run>/:
  new/          the copies that get corrected
  old/          the same copies, never edited
  run.json      what start found: a hash for each living doc and each record
  written.json  for each doc this run wrote, the hashes it may have on disk

apply and undo exit with 0 when all is well, with 1 when a file was refused or
a record or dated section changed on disk, and with 2 on wrong use or an
unusable run.
"""

from __future__ import annotations

import argparse
import bisect
import difflib
import fnmatch
import functools
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time
from collections import Counter, defaultdict
from typing import Iterator, NamedTuple
from urllib.parse import unquote

CONFIG = ".steward/doc-gardner.json"
RUNS = ".steward/doc-gardner"
KEEP_SECONDS = 7 * 86400
MAX_BYTES = 1_000_000
MAX_ROWS = 200
TOP_LINES = 20

DOC_ENDINGS = (".md", ".mdx", ".markdown", ".rst", ".adoc", ".txt")
MARKDOWN = (".md", ".mdx", ".markdown")
OTHER_FOLDERS = {"node_modules", "bower_components", "site-packages", "vendor", "dist", "build", "target",
                 "venv", "virtualenv", "__pycache__"}
RECORD_FOLDERS = {"adr", "adrs", "archive", "decisions", "design-docs", "designs", "incidents", "plans",
                  "postmortems", "proposals", "research", "rfcs", "roadmap", "specs"}
UPDATE_KEYS = {"updated", "lastupdated", "lastreviewed", "lastverified", "lastmod"}
RECORD_WORDS = {"status", "date", "dated", "created", "written", "published", "recorded", "reported", "found",
                "observed", "measured", "tested", "proposed", "decided", "decision", "approved", "accepted",
                "adopted", "superseded"}
LICENCE = re.compile(r"(?i:(third[-_ ]?party[-_ ]?)?(licen[sc]es?|notices?|copying|copyright|unlicense))"
                     r"|LICEN[SC]E[-_. ].+")
CHANGELOG = re.compile(r"(.*[-.])?(change-?logs?|release-?notes?)([-.].*)?|changes|history|news")

YEAR, MONTH_NO, DAY_NO = r"(?:19|20)\d\d", r"(?:0[1-9]|1[0-2])", r"(?:0[1-9]|[12]\d|3[01])"
MONTH = (r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|"
         r"sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?")
DAY = r"(?:0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?"
ONE_OR_TWO = r"(?:0?[1-9]|[12]\d|3[01])"
NUMERIC = (rf"(?<!\d)(?<!\d\.)(?:{YEAR}(?:(?P<ymd>[-/])(?:0?[1-9]|1[0-2])(?P=ymd){ONE_OR_TWO}|\.{MONTH_NO}\.{DAY_NO})"
           rf"|{ONE_OR_TWO}(?P<dmy>[-/.]){ONE_OR_TWO}(?P=dmy){YEAR})(?!\d)")
NAMED = (rf"|(?<!\d){DAY}[\s-]+(?:of\s+)?{MONTH},?[\s-]+{YEAR}(?!\d)"
         rf"|\b{MONTH}[\s-]+{DAY},?[\s-]+{YEAR}(?!\d)")
DATE = re.compile(NUMERIC + NAMED, re.I)
# In text, a date that is part of a path or file name names a file and dates nothing.
DATE_IN_TEXT = re.compile(rf"(?<![/\\]){NUMERIC}(?![-/][a-z]|_[a-z0-9]|(?-i:\.[a-z]))" + NAMED, re.I)
DATE_IN_NAME = re.compile(rf"(?<!\d){YEAR}([-.]?){MONTH_NO}\1{DAY_NO}(?!\d)")
KEY_LINE = re.compile(r"[\s>*_+:-]*([A-Za-z][\w /-]{0,40}?)[\s*_]*(?::[*_]*\s+|=\s*)(.*)")

CODE_SPAN = re.compile(r"``[^`]+(?:`[^`]+)*``|`[^`]*`")
LINK = re.compile(r"(?<!\\)\]\(\s*(?:<([^<>]*)>|([^\s()<>]+(?:\([^\s()<>]*\)[^\s()<>]*)*))"
                  r"|^ {0,3}\[[^\]^][^\]]*\]:\s*(?:<([^<>]+)>|([^\s<>]+))")


class Stop(Exception):
    """Wrong use, an invalid config or an unusable run: exit code 2."""


# -- files

def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def read(base: str, rel: str) -> tuple[bytes | None, str]:
    """The bytes of a regular file that no link leads to, or None and the reason."""
    path = base
    try:
        for part in rel.split("/"):
            path = os.path.join(path, part)
            info = os.lstat(path)
            if stat.S_ISLNK(info.st_mode):
                return None, "is a link or lies behind one"
        if not stat.S_ISREG(info.st_mode):
            return None, "is not a regular file"
        with open(path, "rb") as f:
            return f.read(), ""
    except (FileNotFoundError, NotADirectoryError):
        return None, "is missing"
    except OSError:
        return None, "cannot be read"


def save(path: str, data: bytes) -> None:
    """Replace a file in one step and keep its mode."""
    handle, temp = tempfile.mkstemp(prefix=".doc-gardner-", dir=os.path.dirname(path))
    try:
        with open(handle, "wb") as f:
            f.write(data)
        if os.path.exists(path):
            shutil.copymode(path, temp)
        os.replace(temp, path)
    except BaseException:
        os.unlink(temp)
        raise


def save_json(path: str, value: object) -> None:
    save(path, json.dumps(value, indent=1).encode("ascii"))


# -- dated sections

class Block(NamedTuple):
    """A section. One with a dated heading includes its subsections."""
    title: str
    line: int
    end: int
    text: str
    dated: bool


def code_lines(lines: list[str], kind: str) -> set[int]:
    """The lines in fenced code after the front matter. A block that is never closed counts as text."""
    adoc = kind == ".adoc"
    opening = re.compile(r"(-{4,}|\.{4,})\s*$|(`{3,})[^`]*$" if adoc else r" {0,3}(?:(`{3,})[^`]*$|(~{3,}))")
    found, block, fence, front = set(), [], "", front_matter(lines)
    for i, line in enumerate(lines):
        if i < front:
            continue
        if fence:
            block.append(i)
            mark = line.strip()
            longer = len(mark) == len(fence) if adoc else len(mark) >= len(fence)
            if longer and set(mark) == {fence[0]} and not line.startswith("    "):
                found.update(block)
                fence = ""
        else:
            match = opening.match(line)
            # In AsciiDoc a line of text over dashes of the same length is a title.
            if match and not (adoc and i and lines[i - 1][:1].isalnum()
                              and abs(len(lines[i - 1].rstrip()) - len(line.rstrip())) < 2):
                block, fence = [i], match.group(1) or match.group(2)
    return found


def front_matter(lines: list[str]) -> int:
    """The number of lines of front matter at the top. It may start with comments."""
    first = next((line for line in lines[1:] if not line.startswith("#")), "")
    mark = lines[0].lstrip("\ufeff").rstrip() if lines else ""
    if mark in ("---", "+++") and re.match(r"[\w.-]+\s*[:=]", first):
        for i in range(1, len(lines)):
            if lines[i].rstrip() == mark:
                return i + 1
    return 0


def headings(lines: list[str], kind: str, skip: set[int]) -> Iterator[tuple[int, int, str]]:
    """First line, level and title of each heading. A line that only might be one is text:
    a heading that is missed keeps more text out of reach, one that is made up keeps less."""
    if kind == ".rst":
        yield from rst_headings(lines)
    elif kind == ".adoc":
        for i, line in enumerate(lines):
            match = re.match(r"(={1,6})\s+(\S.*)", line)
            if match and i not in skip:
                yield i, len(match.group(1)), match.group(2).strip()
    elif kind != ".txt":
        yield from markdown_headings(lines, skip)


def markdown_headings(lines: list[str], skip: set[int]) -> Iterator[tuple[int, int, str]]:
    paragraph = None  # its first line, or -1 when it holds a list, a quote, a table or HTML
    for i, line in enumerate(lines):
        if i in skip or not line.strip():
            paragraph = None
            continue
        match = re.match(r" {0,3}(#{1,6})(?:\s+(.*))?$", line)
        if match:
            title = (match.group(2) or "").strip()
            open_title = title.rstrip("#")
            closed = open_title != title and (not open_title or open_title[-1].isspace())
            yield i, len(match.group(1)), open_title.rstrip() if closed else title
            paragraph = None
        elif re.match(r" {0,3}(=+|-+)\s*$", line) and paragraph is not None and paragraph >= 0:
            yield paragraph, 1 if "=" in line else 2, " ".join(s.strip() for s in lines[paragraph:i])
            paragraph = None
        elif re.match(r" {0,3}([-*_])(\s*\1){2,}\s*$", line):
            paragraph = None
        elif re.match(r" {0,3}(?:[>|<]|(?:[*+-]|\d{1,9}[.)])(?:\s|$))", line):
            paragraph = -1
        elif paragraph is None:
            paragraph = -1 if re.match(r" {4}|\t", line) else i


def rst_headings(lines: list[str]) -> Iterator[tuple[int, int, str]]:
    def is_rule(text: str) -> bool:
        return re.match(r"([^\w\s])\1*\s*$", text) is not None

    levels: dict[tuple[str, bool], int] = {}
    used = -1
    for i in range(1, len(lines)):
        rule, title = lines[i].rstrip(), lines[i - 1].strip()
        above = lines[i - 2] if i > 1 else ""
        over = i - 2 > used and above.rstrip() == rule
        if (is_rule(rule) and title and not is_rule(title) and len(rule) >= min(4, len(title))
                and (over or not lines[i - 1][0].isspace() and (not above.strip() or is_rule(above)))):
            used = i
            yield i - 2 if over else i - 1, levels.setdefault((rule[0], over), len(levels) + 1), title


def blocks(data: bytes, name: str) -> list[Block]:
    """The doc as a list of sections, in order."""
    kind = os.path.splitext(name)[1].lower()
    raw = re.findall(r"[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+", data.decode("utf-8", "surrogateescape"))
    lines = [line.rstrip("\r\n") for line in raw]
    if lines:
        lines[0] = lines[0].lstrip("\ufeff")
    front = front_matter(lines)
    code = set() if kind in (".txt", ".rst") else code_lines(lines, kind)
    heads = list(headings(lines, kind, code | set(range(front))))
    if not heads:
        heads = [(0, 0, "whole doc")]
    elif heads[0][0] > 0:
        heads.insert(0, (0, 0, "text before the first heading"))
    found, i = [], 0
    while i < len(heads):
        start, level, title = heads[i]
        dated = DATE.search(title) is not None
        i += 1
        while dated and i < len(heads) and heads[i][1] > level:
            i += 1
        end = heads[i][0] if i < len(heads) else len(lines)
        text = "\n".join(lines[n] for n in range(start, end)
                         if n not in code and not (n < max(front, TOP_LINES) and update_key(lines[n])))
        found.append(Block(title, start + 1, end, "".join(raw[start:end]).rstrip("\r\n"),
                           dated or DATE_IN_TEXT.search(text) is not None))
    return found


def lost_sections(old: list[Block], new: list[Block]) -> list[Block]:
    """The dated sections of old that new does not hold word for word, in the same order
    and on the same side of every undated heading that both have once."""
    def keys(doc: list[Block]) -> list[tuple[bool, str]]:
        return [(b.dated, b.text if b.dated else b.title) for b in doc]

    old_keys, new_keys = keys(old), keys(new)
    counts = Counter(old_keys), Counter(new_keys)
    landmarks = {k for k in old_keys if not k[0] and counts[0][k] == counts[1][k] == 1}
    places = defaultdict(list)
    for i, key in enumerate(new_keys):
        places[key].append(i)
    lost, passed, at = [], set(), 0
    for block, key in zip(old, old_keys):
        if not block.dated:
            passed ^= landmarks & {key}
            continue
        later = bisect.bisect_left(places[key], at)
        if later == len(places[key]):
            lost.append(block)
            continue
        place = places[key][later]
        for other in new_keys[at:place]:
            passed ^= landmarks & {other}
        at = place + 1
        if passed:
            lost.append(block)
    return lost


def broken_links(root: str, rel: str, data: bytes, dated: list[Block]) -> list[str]:
    """Place and target of each Markdown link to a file or folder that is not there.
    Dated sections and code do not count, nor do targets that only a website or a template knows."""
    if not rel.lower().endswith(MARKDOWN):
        return []
    lines = re.split(r"\r\n|\r|\n", data.decode("utf-8", "surrogateescape"))
    skip = code_lines(lines, ".md").union(*(range(b.line - 1, b.end) for b in dated))
    rows = []
    for i, line in enumerate(lines):
        for match in LINK.finditer("" if i in skip else CODE_SPAN.sub("", line)):
            target = "".join(filter(None, match.groups()))
            name = unquote(re.split(r"[?#]", target)[0])
            if not name or re.match(r"/|[A-Za-z][\w+.-]*:", name) or re.search(r"[{}$*]", name):
                continue
            path = os.path.normpath(os.path.join(os.path.dirname(rel), name))
            stem = path[:-5] if path.endswith(".html") else path
            if path.split("/")[0] != ".." and not any(
                    os.path.exists(os.path.join(root, p)) for p in (path, *(stem + e for e in MARKDOWN))):
                rows.append(f"{shown(rel)}:{i + 1}  {shown(target)}")
    return rows


def update_key(line: str) -> bool:
    match = KEY_LINE.match(line)
    return match is not None and re.sub(r"[\s_-]", "", match.group(1).lower()) in UPDATE_KEYS


# -- which docs there are, and which of them are records

def compile_pattern(pattern: str) -> list[re.Pattern[str] | None]:
    """One matcher for each folder name; None stands for `**`."""
    parts = pattern.split("/")
    if parts[-1] == "":
        parts[-1] = "**"
    if any(p in ("", ".", "..") for p in parts) or pattern in ("", "/"):
        raise Stop(f"{CONFIG}: {pattern!r} is not a path relative to the root")
    if any("**" in p and p != "**" for p in parts):
        raise Stop(f"{CONFIG}: in {pattern!r}, ** must stand alone between slashes")
    if parts[-1] == "**":
        parts.append("*")
    return [None if p == "**" else re.compile(fnmatch.translate(p.replace("[", "[[]"))) for p in parts]


def matches(rel: str, pattern: list[re.Pattern[str] | None]) -> bool:
    def reach(places: set[int]) -> set[int]:
        for i, part in enumerate(pattern):
            if i in places and part is None:
                places.add(i + 1)
        return places

    places = reach({0})
    for name in rel.split("/"):
        places = reach({i if pattern[i] is None else i + 1 for i in places if i < len(pattern)
                        and (pattern[i] is None or pattern[i].match(name))})
    return len(pattern) in places


def load_config(root: str) -> dict[str, list[list[re.Pattern[str] | None]]]:
    lists = {"living": [], "records": [], "skip": []}
    data, why = read(root, CONFIG)
    if data is None:
        if why == "is missing":
            return lists
        raise Stop(f"{CONFIG} {why}")
    try:
        config = json.loads(data)
    except ValueError as error:
        raise Stop(f"{CONFIG} is not valid JSON: {error}") from None
    if not isinstance(config, dict):
        raise Stop(f"{CONFIG} must hold one object")
    for key, value in config.items():
        if key not in lists:
            raise Stop(f"{CONFIG}: unknown key {key!r}; the keys are living, records and skip")
        if not isinstance(value, list) or not all(isinstance(p, str) for p in value):
            raise Stop(f"{CONFIG}: {key!r} must be a list of patterns")
        try:
            lists[key] = [compile_pattern(p) for p in value]
        except Stop as stop:
            raise Stop(f"{stop} (in {key!r})") from None
    return lists


def find_docs(root: str) -> list[str]:
    """The docs that git tracks or would track, or that a walk finds when git cannot say."""
    @functools.lru_cache(maxsize=None)
    def left_out(folder: str) -> bool:
        if not folder:
            return False
        parent, name = os.path.split(folder)
        path = os.path.join(root, folder)
        return (left_out(parent) or name.startswith(".") or name in OTHER_FOLDERS or os.path.islink(path)
                or any(os.path.lexists(os.path.join(path, mark)) for mark in ("SKILL.md", "pyvenv.cfg")))

    env = {k: v for k, v in os.environ.items() if k not in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE")}
    try:
        git = subprocess.run(["git", "ls-files", "-co", "--exclude-standard", "-z"], cwd=root, env=env,
                             stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        listed = {os.fsdecode(name) for name in git.stdout.split(b"\0") if name and not git.returncode}
    except OSError:
        listed = set()
    if not listed:  # no git, or a folder that the repo around it ignores
        for folder, folders, files in os.walk(root):
            rel = os.path.relpath(folder, root)
            rel = "" if rel == "." else rel + "/"
            folders[:] = [f for f in folders if not left_out(rel + f)]
            listed.update(rel + f for f in files)
    return sorted(rel for rel in listed
                  if rel.lower().endswith(DOC_ENDINGS) and os.path.basename(rel) != "SKILL.md"
                  and not left_out(os.path.dirname(rel))
                  and os.path.isfile(os.path.join(root, rel)) and not os.path.islink(os.path.join(root, rel)))


def record_reason(rel: str, data: bytes) -> str:
    """Why the doc is a record, or "" for a living doc."""
    names = [name.lower().replace("_", "-") for name in rel.split("/")]
    names[-1] = os.path.splitext(names[-1])[0]
    if DATE.search("/".join(names)) or any(map(DATE_IN_NAME.search, names)):
        return "date in the path"
    for name in names[:-1]:
        if name in RECORD_FOLDERS:
            return f"folder {name}"
    if any(CHANGELOG.fullmatch(name.replace(" ", "-")) for name in names):
        return "changelog or release notes"
    kind = os.path.splitext(rel)[1].lower()
    lines = data.decode("utf-8", "surrogateescape").lstrip("\ufeff").splitlines()
    code = set() if kind in (".txt", ".rst") else code_lines(lines, kind)
    for i, line in enumerate(lines[:TOP_LINES]):
        match = KEY_LINE.match(line)
        if (match and i not in code and DATE_IN_TEXT.search(match.group(2)) and not update_key(line)
                and RECORD_WORDS.intersection(re.findall("[a-z]+", match.group(1).lower()))):
            return "dated line at the top"
    return ""


# -- output

def shown(name: str) -> str:
    """A name or title on one line, whatever it holds."""
    return name if name.isprintable() else json.dumps(name)


def show(run: str, title: str, rows: list[str]) -> None:
    if not rows:
        print(f"{title}: none")
        return
    print(f"{title} ({len(rows)}):")
    for row in rows[:MAX_ROWS]:
        print(f"  {row}")
    if len(rows) > MAX_ROWS:
        path = os.path.join(run, title.lower().replace(" ", "-") + ".txt")
        save(path, "".join(row + "\n" for row in rows).encode("utf-8", "backslashreplace"))
        print(f"  ... all {len(rows)} are in: {path}")


def print_diff(rel: str, old: bytes, new: bytes) -> None:
    before, after = (data.decode("utf-8", "replace").split("\n") for data in (old, new))
    name = shown(rel)
    print("\n".join(difflib.unified_diff(before, after, f"a/{name}", f"b/{name}", lineterm="")) + "\n")


# -- the three commands

def changed_files(root: str, given: list[str]) -> list[str]:
    rows = set()
    for name in given:
        places = []
        for base in (root, os.getcwd()):
            path = os.path.normpath(os.path.join(base, name))
            path = os.path.join(os.path.realpath(os.path.dirname(path)), os.path.basename(path))
            rel = os.path.relpath(path, root)
            if rel != ".." and not rel.startswith("../"):
                places.append((os.path.lexists(path), os.path.lexists(os.path.dirname(path)), rel))
        if not places:
            raise Stop(f"--changed {shown(name)} is outside {root}")
        exists, _, rel = max(places, key=lambda place: place[:2])
        rows.add(shown(rel) + ("" if exists else "  not on disk"))
    return sorted(rows)


def start(root: str, changed: list[str]) -> int:
    root = os.path.realpath(root)
    if not os.path.isdir(root):
        raise Stop(f"{root} is not a folder")
    base = os.path.join(root, RUNS)
    for folder in (os.path.dirname(base), base):
        if os.path.islink(folder) or os.path.lexists(folder) and not os.path.isdir(folder):
            raise Stop(f"{folder} is a link or not a folder")
    config = load_config(root)
    changed = changed_files(root, changed)

    living, records, left, sections, broken, texts = {}, {}, [], [], [], {}
    for rel in find_docs(root):
        listed = {key for key, patterns in config.items() if any(matches(rel, p) for p in patterns)}
        big = os.path.getsize(os.path.join(root, rel)) > MAX_BYTES
        data, why = (b"", "") if big else read(root, rel)
        *folders, name = rel.split("/")
        reason = (f"skip in {CONFIG}" if "skip" in listed
                  else "licence" if not listed and (
                      LICENCE.fullmatch(os.path.splitext(name)[0])
                      or {"licenses", "licences"}.intersection(f.lower() for f in folders))
                  else "over 1 MB" if big else why if data is None
                  else "not plain text" if b"\0" in data else "")
        if reason:
            left.append(f"{shown(rel)}  {reason}")
            continue
        reason = (f"records in {CONFIG}" if "records" in listed
                  else "" if "living" in listed else record_reason(rel, data))
        if reason:
            records[rel] = {"sha": digest(data), "reason": reason}
            continue
        dated = [] if "living" in listed else [b for b in blocks(data, rel) if b.dated]
        sections += [f'{shown(rel)}:{b.line}  "{shown(b.title)}"' for b in dated]
        broken += broken_links(root, rel, data, dated)
        living[rel] = {"sha": digest(data), "dated": len(dated)}
        texts[rel] = data

    os.makedirs(base, exist_ok=True)
    for name in os.listdir(base):
        old = os.path.join(base, name)
        if (not os.path.islink(old) and os.path.isfile(os.path.join(old, "run.json"))
                and time.time() - os.stat(old).st_mtime > KEEP_SECONDS):
            shutil.rmtree(old, ignore_errors=True)
    run = tempfile.mkdtemp(prefix=time.strftime("%Y%m%d-%H%M%S-"), dir=base)
    try:
        save(os.path.join(run, ".gitignore"), b"*\n")
        for copies in ("new", "old"):
            os.mkdir(os.path.join(run, copies))
            for rel, data in texts.items():
                path = os.path.join(run, copies, rel)
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with open(path, "wb") as f:
                    f.write(data)
        save_json(os.path.join(run, "written.json"), {})
        save_json(os.path.join(run, "run.json"), {"living": living, "records": records})
    except BaseException:
        shutil.rmtree(run, ignore_errors=True)
        raise

    print(f"Run: {run}")
    whole = "repo" if os.path.lexists(os.path.join(root, ".git")) else "folder"
    print("Scope: " + ("the changed files below" if changed else f"the whole {whole}, because no --changed was given"))
    if changed:
        show(run, "Changed files", changed)
    show(run, "Living docs", [shown(rel) for rel in living])
    show(run, "Dated sections in living docs", sections)
    show(run, "Broken links in living docs", broken)
    show(run, "Records", [f"{shown(rel)}  {record['reason']}" for rel, record in records.items()])
    show(run, "Left out", left)
    return 0


class Run:
    """A run folder that start made, checked before use."""

    def __init__(self, path: str) -> None:
        self.path = os.path.abspath(path)
        base = os.path.dirname(self.path)
        self.root = os.path.dirname(os.path.dirname(base))
        if os.path.join(self.root, RUNS) != base:
            raise Stop(f"{self.path} is not a run folder")
        for folder in (os.path.dirname(base), base, self.path, *(os.path.join(self.path, n) for n in ("new", "old"))):
            if os.path.islink(folder) or not os.path.isdir(folder):
                raise Stop(f"unusable run: {folder} is missing or a link")
        try:
            state, self.log = (self._json(name) for name in ("run.json", "written.json"))
            self.living = {rel: (item["sha"], int(item["dated"])) for rel, item in state["living"].items()}
            self.records = {rel: (item["sha"], str(item["reason"])) for rel, item in state["records"].items()}
            if not all(rel in self.living and isinstance(shas, list) and shas for rel, shas in self.log.items()):
                raise ValueError("written.json does not fit run.json")
            for rel in (*self.living, *self.records):
                *folders, name = rel.split("/")
                if name in ("", ".", "..") or not name.lower().endswith(DOC_ENDINGS) or any(
                        not folder or folder.startswith(".") for folder in folders):
                    raise ValueError("run.json holds a path that start would not list")
        except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
            raise Stop(f"unusable run {self.path}: {error!r}") from None
        self.old = {}
        for rel, (sha, _) in self.living.items():
            data, why = read(os.path.join(self.path, "old"), rel)
            if data is None or digest(data) != sha:
                raise Stop(f"unusable run {self.path}: old/{shown(rel)} {why or 'was edited'}")
            self.old[rel] = data

    def _json(self, name: str) -> dict:
        data, why = read(self.path, name)
        if data is None:
            raise ValueError(f"{name} {why}")
        return json.loads(data)

    def ours(self, rel: str, data: bytes | None) -> bool:
        """Is this the text that start copied, or the last one this run wrote?"""
        return data is not None and digest(data) in self.log.get(rel, [self.living[rel][0]])

    def put(self, rel: str, have: bytes, want: bytes) -> None:
        """Write a real doc. The log is written first, so a run that is cut off knows its own text."""
        log, before = os.path.join(self.path, "written.json"), dict(self.log)
        self.log[rel] = [digest(have), digest(want)]
        save_json(log, self.log)
        try:
            save(os.path.join(self.root, rel), want)
        except OSError:
            self.log = before
            save_json(log, self.log)
            raise
        self.log[rel] = [digest(want)]
        save_json(log, self.log)


def refusal(run: Run, rel: str, want: bytes) -> str:
    """Why a changed copy must not be written, or ""."""
    if not want.strip():
        return "the copy is empty"
    if run.living[rel][1]:
        lost = lost_sections(blocks(run.old[rel], rel), blocks(want, rel))
        if lost:
            return "a dated section was edited, moved or removed: " + titles(lost)
    return ""


def titles(sections: list[Block]) -> str:
    more = f" and {len(sections) - 10} more" if len(sections) > 10 else ""
    return ", ".join(f'"{shown(b.title)}"' for b in sections[:10]) + more


def apply(path: str) -> int:
    run = Run(path)
    copies = os.path.join(run.path, "new")
    refused, outside = {}, []
    for rel in run.living:
        want, why_copy = read(copies, rel)
        have, why_doc = read(run.root, rel)
        if want is None:
            refused[rel] = f"the copy {why_copy}"
        elif not run.ours(rel, have):
            if run.ours(rel, want):
                outside.append(rel)
            else:
                refused[rel] = f"the real doc {why_doc or 'changed on disk, and not by this run'}"
        elif want != have:
            reason = refusal(run, rel, want)
            if not reason:
                try:
                    run.put(rel, have, want)
                except OSError as error:
                    reason = f"the real doc cannot be written: {error.strerror}"
            if reason:
                refused[rel] = reason
            else:
                print_diff(rel, have, want)
    for folder, folders, files in os.walk(copies):
        for name in files + [f for f in folders if os.path.islink(os.path.join(folder, f))]:
            rel = os.path.relpath(os.path.join(folder, name), copies)
            if rel in run.records:
                refused[rel] = f"it is a record: {run.records[rel][1]}"
            elif rel not in run.living:
                refused[rel] = "it is new, and this script only corrects docs that exist"

    past, written, broken = {}, [], []
    for rel, (sha, reason) in run.records.items():
        data, why = read(run.root, rel)
        if data is None or digest(data) != sha:
            past[rel] = f"record ({reason}) {why or 'was edited'}"
    for rel, (sha, dated) in run.living.items():
        data, why = read(run.root, rel)
        if data is not None:
            broken += broken_links(run.root, rel, data, [b for b in blocks(data, rel) if b.dated] if dated else [])
            if digest(data) == sha:
                continue
        if rel in run.log and run.ours(rel, data):
            written.append(rel)
        lost = lost_sections(blocks(run.old[rel], rel), blocks(data or b"", rel)) if dated else []
        if lost:
            past[rel] = f"dated section {titles(lost)} {why or 'was edited, moved or removed'}"

    held = Counter(reason for _, reason in run.records.values()).most_common()
    print(f"doc-gardner run {os.path.basename(run.path)} in {run.root}")
    print("Result: " + ("NOT CLEAN, see the refused and changed files below" if refused or past else "ok"))
    show(run.path, "Written", [shown(rel) for rel in sorted(written)])
    show(run.path, "Refused", [f"{shown(rel)}  {why}" for rel, why in sorted(refused.items())])
    show(run.path, "Changed on disk past this script", [f"{shown(rel)}  {why}" for rel, why in sorted(past.items())])
    show(run.path, "Other docs that changed outside the run", [shown(rel) for rel in outside if rel not in past])
    show(run.path, "Links still broken", broken)
    print(f"Records held back: {len(run.records)}"
          + (" (" + ", ".join(f"{reason} {count}" for reason, count in held) + ")" if held else ""))
    print(f"Dated sections held back: {sum(dated for _, dated in run.living.values())}")
    return 1 if refused or past else 0


def undo(path: str) -> int:
    run = Run(path)
    back, left = [], []
    for rel in sorted(run.log):
        have, why = read(run.root, rel)
        if have == run.old[rel]:
            continue
        if not run.ours(rel, have):
            left.append(f"{shown(rel)}  the real doc {why or 'changed on disk, and not by this run'}")
            continue
        try:
            run.put(rel, have, run.old[rel])
            back.append(shown(rel))
        except OSError as error:
            left.append(f"{shown(rel)}  the real doc cannot be written: {error.strerror}")
    show(run.path, "Put back", back)
    show(run.path, "Left as it is", left)
    return 1 if left else 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Write corrections to living docs, never to records.")
    commands = parser.add_subparsers(dest="command", required=True)
    command = commands.add_parser("start", help="copy the living docs and list them and the records")
    command.add_argument("root")
    command.add_argument("--changed", nargs="+", default=[], metavar="FILE",
                         help="changed files, relative to the root or to the current folder")
    for name, text in (("apply", "write the corrected copies"), ("undo", "put back the replaced text")):
        commands.add_parser(name, help=text).add_argument("run")
    args = parser.parse_args()
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="backslashreplace")
    try:
        if os.sep != "/":
            raise Stop("this script does not run on Windows: it would not recognise the folders that hold records")
        if args.command == "start":
            return start(args.root, args.changed)
        return apply(args.run) if args.command == "apply" else undo(args.run)
    except (Stop, OSError) as error:
        print(f"doc_gardner: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
