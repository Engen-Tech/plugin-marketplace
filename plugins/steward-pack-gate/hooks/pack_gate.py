#!/usr/bin/env python3
"""steward-pack-gate: asks for a pack review of changed files.

Harness hooks call `pack_gate.py <claude|codex|copilot|pi> <session-start|pre-tool|stop>`
with a JSON payload on stdin. A hook prints at most one JSON object, always
exits 0 and fails open. An unknown harness or mode exits 2.

An agent runs these, from any folder. They exit 1 with the cause on stderr
when they cannot do what was asked:

  review <pack> <SKILL.md> <files or folders...>
  record <ticket file>                     (verdicts as JSON on stdin)
  pause [--in <folder>] "<reason>"
  accept <pack> "<reason>" <files or folders...>

`@<file>` stands for the paths listed in that file, quoted as in a shell.
Stdlib only, python3.9+.
"""

import json
import os
import re
import shlex
import sys
import uuid
from typing import Optional

sys.dont_write_bytecode = True  # leave no files in the installed plugin
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import pack_gate_files as files  # noqa: E402
import pack_gate_shell as shell  # noqa: E402

NAME = "steward-pack-gate"
SCRIPT = os.path.abspath(__file__)
# PACK-OVERRIDE(py.3): gate_is_on reads the variable each entry names, as it does for Claude Code
# and Codex; a settings object for one lookup would only wrap os.environ.
CONFIG_DIRS = {"claude": ("CLAUDE_CONFIG_DIR", ".claude"), "codex": ("CODEX_HOME", ".codex"),
               "copilot": ("COPILOT_HOME", ".copilot"), "pi": ("PI_CODING_AGENT_DIR", ".pi/agent")}
BLOCKS_PER_TURN = 3
FILES_SHOWN = 20
# Codex cuts hook text at about 2,500 tokens, Claude Code at 10,000 characters.
MESSAGE_BYTES = 7000
WAITING_TASKS = ("subagent", "workflow", "teammate")
PATCH_PATH_RE = re.compile(r"^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+?)\s*$", re.M)
TELL = "If your reply ends without a review, say so in your reply: name the files and the reason."


def size(text):
    return len(text.encode("utf-8", "replace"))


def quote(text):
    """Quote for a shell. Control characters and bytes that are not UTF-8
    become $'...', so that a command stays on one line and can be printed."""
    if not any(ord(c) < 32 or ord(c) == 127 or 0xD800 <= ord(c) < 0xE000 for c in text):
        return shlex.quote(text)
    return "$'" + "".join(
        chr(b) if 32 <= b < 127 and b not in b"\\'" else "\\%03o" % b for b in os.fsencode(text)) + "'"


def command(*words):
    """A full command line. A word like <reason> is for the agent to fill in."""
    return " ".join(["python3", quote(SCRIPT)] + [
        '"%s"' % w if re.match(r"<[\w .]+>\Z", w) else quote(w) for w in words])


def count(number, noun):
    return "%d %s%s" % (number, noun, "" if number == 1 else "s")


# ---------------------------------------------------------------------------
# Messages
# ---------------------------------------------------------------------------


class Finding:
    """The open files of one pack in one folder."""

    def __init__(self, session, pack, paths):
        self.root, self.pack = session.root, pack
        self.paths = sorted(paths)
        self.full = [os.path.join(self.root, p) for p in self.paths]
        self._list_name = "open-%s.txt" % files.digest(os.fsencode(session.path + "\0" + pack))[:12]
        self._list = None

    def list_file(self):
        """The complete list in a file, one quoted path on each line."""
        if self._list is None:
            text = "".join(shlex.quote(p) + "\n" for p in self.full)
            try:
                self._list = files.put_in_inbox(self.root, self._list_name, text)
            except OSError:
                self._list = os.path.join(STORE.sessions, self._list_name)
                files.write_text(self._list, text)
        return self._list

    def text(self, shown, inline):
        lines = ["", "%s: %s in %s" % (self.pack, count(len(self.full), "file"), quote(self.root))]
        # A `python3` wrapper may damage arguments that are not UTF-8.
        plain = not any(0xD800 <= ord(c) < 0xE000 for path in self.full for c in path)
        if plain and len(self.full) <= FILES_SHOWN and size(" ".join(self.full)) <= inline:
            named = self.full
        else:
            named = ["@" + self.list_file()]
            lines += ["  " + quote(p) for p in self.paths[:shown]]
            if len(self.paths) > shown:
                lines.append("  %d more; the complete list is in %s"
                             % (len(self.paths) - shown, quote(self.list_file())))
        lines.append("  " + command("review", self.pack, "<path of its SKILL.md>", *named))
        lines.append("  " + command("accept", self.pack, "<reason>", *named))
        return "\n".join(lines)


def review_request(findings, moment, pause_root=None):
    total = len({path for f in findings for path in f.full})
    head = "%s: %s changed and not reviewed. Review before %s." % (NAME, count(total, "file"), moment)
    tail = [
        "",
        "For each pack: load its skill, run the `review` command with the path of the skill's SKILL.md, and "
        "follow what it prints. Use a separate reviewer if you can start one, and tell it what you changed.",
        "`accept` is for a change that is not yours, such as a pull, a generator or an edit by the operator, "
        "and for a pack that is not installed.",
    ]
    if pause_root:
        tail += ["If the work is not done or you have a question for the operator, let one finish through:",
                 "  " + command("pause", "--in", pause_root, "<reason>")]
    else:
        tail.append("`pause` does not allow this command.")
    tail = "\n".join(tail + [TELL])

    room = MESSAGE_BYTES - size(head) - size(tail) - 100
    for shown, inline in ((FILES_SHOWN, 2000), (FILES_SHOWN, 0), (5, 0), (1, 0), (0, 0)):
        parts = [f.text(shown, inline) for f in findings]
        if sum(size(p) + 1 for p in parts) <= room:
            break
    kept = []
    for part in parts:
        if kept and size(part) + 1 > room:
            break
        kept.append(part)
        room -= size(part) + 1
    if len(kept) < len(parts):
        kept.append("\n%s: you will be asked about them next." % count(len(parts) - len(kept), "more pack"))
    return "\n".join([head] + kept + [tail])


def let_through(findings, why, here):
    """The line for the operator when a finish goes through."""
    short = all(f.root == here for f in findings)
    names = [quote(n) for n in sorted({n for f in findings for n in (f.paths if short else f.full)})]
    shown = names[:FILES_SHOWN]
    while len(shown) > 1 and size(", ".join(shown)) > MESSAGE_BYTES // 2:
        shown.pop()
    more = " and %d more" % (len(names) - len(shown)) if len(shown) < len(names) else ""
    return "%s: %s%s not reviewed (%s)" % (NAME, ", ".join(shown), more, why)


# ---------------------------------------------------------------------------
# Hooks
# ---------------------------------------------------------------------------

STORE = files.Store(os.environ)


class Call:
    """One hook call."""

    def __init__(self, harness: str, payload: dict) -> None:
        self.harness, self.payload = harness, payload
        cwd = payload.get("cwd")
        self.cwd = cwd if isinstance(cwd, str) and cwd else os.getcwd()
        self.session_id = payload.get("session_id")
        if harness == "copilot" and payload.get("parent_agent_id"):
            # A Copilot subagent has its own session id. It answers to its main
            # session, as on Claude Code, where both share one.
            self.session_id = payload["parent_agent_id"]
        self.usable = isinstance(self.session_id, str) and bool(self.session_id)
        self.from_subagent = harness in ("claude", "copilot") and bool(payload.get("agent_id"))

    def roots(self):
        """The folders this session answers for, the current one first."""
        here = files.find_root(self.cwd)
        return list(dict.fromkeys(([here] if here else []) + STORE.roots(self.session_id)))


def gate_is_on(harness):
    variable, folder = CONFIG_DIRS[harness]
    config = os.environ.get(variable) or os.path.join("~", folder)
    try:
        with open(os.path.join(os.path.expanduser(config), NAME, "gate"), encoding="utf-8") as f:
            value = f.read().strip().lower()
    except (OSError, ValueError):
        value = ""
    if value not in ("on", "off"):
        value = os.environ.get("STEWARD_PACK_GATE", "").strip().lower()
    return value != "off"


def session_start(call):
    if call.from_subagent:
        return None
    for root in call.roots():
        STORE.empty_inbox(root)
        known = STORE.is_known(call.session_id, root)
        session = STORE.load(call.session_id, root)
        if known and call.payload.get("source") == "resume":
            try:
                gate = files.load_gate(root)
            except files.InvalidGate:
                continue
            if gate:
                session.reopen(gate)
                session.save()
    STORE.clean()
    return None


def pre_tool(call: Call) -> Optional[dict]:
    tool_input = call.payload.get("tool_input")
    if isinstance(tool_input, str):  # Copilot sends an edit as a bare patch
        tool_input = {"patch": tool_input}
    tool_input = tool_input if isinstance(tool_input, dict) else {}
    text = tool_input.get("command") if call.payload.get("tool_name") == "Bash" else None
    text = text if isinstance(text, str) else ""

    # A folder is fingerprinted before the first call that names it runs. One
    # that fails here must not keep the others from being checked below.
    named = map(files.find_root, named_paths(call, tool_input, text))
    for root in dict.fromkeys(filter(None, named)):
        try:
            if not STORE.is_known(call.session_id, root):
                STORE.load(call.session_id, root)
            STORE.empty_inbox(root)
        except (OSError, ValueError):
            continue
    if not text:
        return None

    gates, combined = [], False
    for root in call.roots():
        try:
            gate = files.load_gate(root)
        except files.InvalidGate:
            continue
        if gate and gate.hard:
            found = shell.find_before(text, gate.before, root, call.cwd)
            combined = combined or found == "combined"
            if found:
                gates.append(gate)
    if combined:
        return deny("%s: run this command in a shell call of its own, with at most a `cd` before it. "
                    "The gate cannot see a change that is made in the same call." % NAME)
    if gates:
        for root in call.roots():
            STORE.empty_inbox(root)
    findings = []
    for gate in gates:
        session = STORE.load(call.session_id, gate.root)
        found = session.find_open(gate, session.look(gate), STORE)
        findings += [Finding(session, pack, paths) for pack, paths in found.items()]
    return deny(review_request(findings, "this command runs") + ignored()) if findings else None


def named_paths(call: Call, tool_input: dict, text: str) -> list:
    folders, paths = [call.cwd], []
    if text:
        try:
            folders, paths = shell.folders_and_paths(shell.parse(text), call.cwd)
        except (OSError, ValueError, RecursionError):
            pass  # go on with the folder the session runs in
    for key in ("file_path", "notebook_path", "path"):  # Copilot names the file in "path"
        if isinstance(tool_input.get(key), str):
            paths.append(shell.resolve(call.cwd, tool_input[key]))
    for key in ("command", "input", "patch"):
        if isinstance(tool_input.get(key), str):
            paths += [shell.resolve(folder, path) for path in PATCH_PATH_RE.findall(tool_input[key])
                      for folder in folders]
    return folders + paths


def ignored():
    """One paragraph about inbox files that did not count, or nothing."""
    if not STORE.ignored:
        return ""
    return ("\n\nIgnored in .steward/inbox: %s. They came with the repo, or your shell uses another state folder "
            "than the hooks (XDG_STATE_HOME)." % ", ".join(STORE.ignored[:5]))


def deny(reason):
    return {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                                   "permissionDecisionReason": reason}}


def stop(call):
    if call.from_subagent:
        return None
    roots = call.roots()
    pauses = []
    for root in roots:
        STORE.empty_inbox(root)
        pauses += STORE.take_pauses(root)
    sessions = [STORE.load(call.session_id, root) for root in roots]
    continued = call.payload.get("stop_hook_active") is True
    blocks = max([s.blocks for s in sessions] or [0]) if continued else 0

    findings, to_ask, invalid, new_invalid = [], [], [], []
    for session in sessions:
        try:
            gate = files.load_gate(session.root)
        except files.InvalidGate as error:
            invalid.append(str(error))
            if session.told != error.version:
                new_invalid.append((session, error))
            continue
        if not gate:
            continue
        session.files = session.look(gate)
        session.open = session.find_open(gate, session.files, STORE)
        for pack, paths in session.open.items():
            findings.append(Finding(session, pack, paths))
            if not gate.hard:
                paths = [p for p, sha in paths.items() if pack + " " + sha not in session.asked]
            if paths:
                to_ask.append((session, Finding(session, pack, paths)))

    why = None
    tasks = call.payload.get("background_tasks")
    if pauses:
        why = "paused: " + "; ".join(pauses)[:500]
    elif any(isinstance(t, dict) and t.get("type") in WAITING_TASKS
             for t in (tasks if isinstance(tasks, list) else [])):
        why = "background agents are running"
    elif not to_ask and not new_invalid:
        why = "already asked once, soft mode"
    elif blocks >= BLOCKS_PER_TURN:
        why = "asked three times"

    if not why:
        blocks += 1
        for session, finding in to_ask:
            session.asked += [finding.pack + " " + session.open[finding.pack][p] for p in finding.paths]
        for session, error in new_invalid:
            session.told = error.version
    for session in sessions:
        session.blocks = blocks
        session.save()  # before anything is printed: an unsaved count could block forever

    if not why:
        parts = ["%s: %s\nUntil it is fixed, its folder is not gated. Fix it, or tell the operator."
                 % (NAME, str(error)[:1000]) for _, error in new_invalid[:2]]
        if to_ask:
            parts.append(review_request([f for _, f in to_ask], "you finish this turn", to_ask[0][0].root) + ignored())
        return {"decision": "block", "reason": "\n\n".join(parts)}
    lines = [let_through(findings, why, files.find_root(call.cwd))] if findings else []
    lines += ["%s: %s" % (NAME, text[:1000]) for text in invalid[:2]]
    return {"systemMessage": "\n".join(lines)} if lines else None


HOOKS = {"session-start": session_start, "pre-tool": pre_tool, "stop": stop}


def run_hook(harness, mode):
    try:
        payload = json.loads(sys.stdin.buffer.read().decode("utf-8", "replace"))
        if not isinstance(payload, dict) or not gate_is_on(harness):
            return 0
        call = Call(harness, payload)
        output = HOOKS[mode](call) if call.usable else None
        if output:
            # A lone surrogate would make the JSON unreadable for the harness.
            text = json.dumps(output, ensure_ascii=False).encode("utf-8", "replace")
            sys.stdout.buffer.write(text + b"\n")
            sys.stdout.buffer.flush()
    except Exception:  # fail open, always
        pass
    return 0


# ---------------------------------------------------------------------------
# Commands for the agent
# ---------------------------------------------------------------------------


class Refused(Exception):
    """The command cannot do what was asked; the text says why."""


def need_reason(reason):
    if not reason.strip() or reason.strip() == "<reason>":
        raise Refused("give a reason")
    return reason.strip()


def need_root(path):
    root = files.find_root(path)
    if not root:
        raise Refused("there is no %s at or above %s" % (files.GATE_FILE, path))
    return root


def new_name(kind):
    return "%s-%s.json" % (kind, uuid.uuid4().hex[:12])


def gated_files(pack, arguments):
    """The folder, {path: hash} of the files that the arguments stand for, and
    the arguments that this pack does not gate."""
    paths, missing_is_fine = [], set()
    for argument in arguments:
        if argument.startswith("@") and not os.path.lexists(argument):
            try:
                with open(argument[1:], encoding="utf-8", errors="surrogateescape") as f:
                    listed = shlex.split(f.read())
            except (OSError, ValueError) as error:
                raise Refused("cannot read the list %s: %s" % (argument[1:], error))
            paths += listed
            missing_is_fine.update(listed)
        else:
            paths.append(argument)

    roots, wanted, left_out = set(), [], []
    for path in paths:
        if not os.path.lexists(path):
            if path in missing_is_fine:
                left_out.append(path)
                continue
            raise Refused("there is no file %s" % quote(path))
        if os.path.isdir(path):
            real = os.path.realpath(path)
            roots.add(need_root(real))
        else:
            folder = os.path.realpath(os.path.dirname(path) or ".")
            real = os.path.join(folder, os.path.basename(path))
            roots.add(need_root(folder))
        wanted.append((path, real))
    if len(roots) > 1:
        raise Refused("these files belong to different gate files; name the files of one gated folder at a time: "
                      + ", ".join(sorted(roots)))
    if not roots:
        raise Refused("none of these files exist")
    root = roots.pop()
    gate = files.load_gate(root)
    if pack not in gate.packs:
        raise Refused("%s does not gate %s; it gates %s"
                      % (os.path.join(root, files.GATE_FILE), pack, ", ".join(gate.packs)))

    found = {}
    for path, real in wanted:
        relative = os.path.relpath(real, root)
        if files.SKIP_FOLDERS.intersection(relative.split(os.sep)):
            marks = {}
        elif os.path.isdir(real):
            marks = files.scan(gate, {}, "" if relative == "." else relative)
        else:
            marks = {relative: files.fingerprint(real)}
        marks = {p: mark[2] for p, mark in marks.items() if mark and gate.packs[pack].match(p)}
        found.update(marks)
        if not marks:
            left_out.append(path)
    if not found:
        raise Refused("%s gates none of these: %s" % (pack, ", ".join(map(quote, left_out))))
    return root, found, left_out


def read_rules(path):
    """The rule ids in the "Review checklist" section of a SKILL.md."""
    try:
        with open(path, encoding="utf-8-sig", errors="replace") as f:
            lines = f.read().splitlines()
    except OSError as error:
        raise Refused("cannot read the pack's SKILL.md at %s: %s" % (quote(path), error.strerror))
    rules, inside, seen = [], False, False
    for number, line in enumerate(lines, 1):
        if re.match(r"##? ", line):
            inside = line.strip() == "## Review checklist"
            seen = seen or inside
        elif inside and re.match(r"\s*[-*+]\s+(\[|\S*\.\d+\b)", line):
            match = re.match(r"- \[ \] (([a-z0-9]+)\.\d+) — \S", line)
            problem = None
            if not match:
                problem = "is not `- [ ] <prefix>.<n> — <rule>`"
            elif match.group(1) in rules:
                problem = "repeats the id " + match.group(1)
            elif rules and rules[0].split(".")[0] != match.group(2):
                problem = "has another prefix than " + rules[0]
            if problem:
                raise Refused("%s line %d %s: %s" % (quote(path), number, problem, line.strip()[:200]))
            rules.append(match.group(1))
    if not rules:
        raise Refused("%s has no %s" % (
            quote(path), "rule in its Review checklist" if seen else '"## Review checklist" section'))
    return rules


def cmd_review(arguments):
    if len(arguments) < 3:
        raise Refused("usage: review <pack> <SKILL.md> <files or folders...>")
    pack, skill = arguments[:2]
    rules = read_rules(skill)
    root, found, left_out = gated_files(pack, arguments[2:])
    ticket = STORE.post(root, new_name("ticket"), {"pack": pack, "rules": rules, "files": found})
    out = ["Review of %s in %s with %s." % (count(len(found), "file"), quote(root), pack),
           "Rules: " + ", ".join(rules)]
    if left_out:
        out.append("Left out, because this pack does not gate them: " + ", ".join(map(quote, left_out)))
    out += [
        "Judge what changed in these files, as they are now, against every rule. Then replace each <verdict> and run:",
        "",
        command("record", ticket) + " <<'VERDICTS'",
        json.dumps({rule: "<verdict>" for rule in rules}, indent=1),
        "VERDICTS",
        "",
        'A verdict is "pass", "override: <reason>" or "n/a: <reason>". A miss is not recorded: fix it, then run '
        "`review` again. An edit made after this moment is a new version and needs a new review.",
    ]
    return "\n".join(out)


def cmd_record(arguments):
    if len(arguments) != 1:
        raise Refused("usage: record <ticket file>, with the verdicts as JSON on standard input")
    ticket = os.path.abspath(arguments[0])
    inbox, name = os.path.split(ticket)
    data = {}
    if inbox.endswith(os.sep + files.INBOX) and name.startswith("ticket-"):
        root = os.path.realpath(inbox[:-len(files.INBOX) - 1])
        problem = files.inbox_problem(root)
        if problem:
            raise Refused(problem)
        ticket = os.path.join(root, files.INBOX, name)
        if files.OWN_NAMES["inbox"].match(name) and files.is_regular(ticket):
            data = STORE.read_post(ticket)
    if not data:
        raise Refused("%s is not a ticket, or it is used or expired; run `review` again" % quote(arguments[0]))
    try:
        verdicts = json.loads(sys.stdin.buffer.read().decode("utf-8", "replace"))
    except ValueError as error:
        raise Refused("the verdicts on standard input are not JSON: %s" % error)
    if not isinstance(verdicts, dict):
        raise Refused("the verdicts must be a JSON object with one entry for each rule")

    rules = data["rules"]
    problems = []
    missing = [r for r in rules if r not in verdicts]
    unknown = [r for r in verdicts if r not in rules]
    wrong = [r for r in rules if r in verdicts and not is_verdict(verdicts[r])]
    if missing:
        problems.append("no verdict for " + ", ".join(missing))
    if unknown:
        problems.append("unknown rule " + ", ".join(unknown))
    if wrong:
        problems.append('%s must be "pass", "override: <reason>" or "n/a: <reason>"; after a miss, fix the files '
                        "and run `review` again" % ", ".join(wrong))
    if problems:
        raise Refused("not recorded: " + ". ".join(problems))

    changed = [p for p, sha in data["files"].items()
               if (files.fingerprint(os.path.join(root, p)) or [None] * 3)[2] != sha]
    STORE.post(root, new_name("record"), {"pack": data["pack"], "verdicts": verdicts, "files": data["files"]})
    files.remove(ticket)
    out = "Recorded: %s for %s." % (data["pack"], count(len(data["files"]), "file"))
    if changed:
        out += "\nChanged since the ticket was written, so the new version still needs a review: " \
            + ", ".join(map(quote, changed))
    return out


def is_verdict(value):
    if not isinstance(value, str):
        return False
    match = re.match(r"(?:override|n/a):\s*(\S.*)\Z", value, re.S)
    return value == "pass" or bool(match and match.group(1).strip() != "<reason>")


def cmd_pause(arguments):
    folder = os.getcwd()
    if arguments[:1] == ["--in"] and len(arguments) > 1:
        folder, arguments = arguments[1], arguments[2:]
    if len(arguments) != 1:
        raise Refused('usage: pause [--in <folder>] "<reason>"')
    reason = need_reason(arguments[0])
    STORE.post(need_root(folder), new_name("pause"), {"reason": reason})
    return "The next finish goes through without a review. " + TELL


def cmd_accept(arguments):
    if len(arguments) < 3:
        raise Refused('usage: accept <pack> "<reason>" <files or folders...>')
    pack, reason = arguments[0], need_reason(arguments[1])
    root, found, left_out = gated_files(pack, arguments[2:])
    STORE.post(root, new_name("accept"), {"pack": pack, "accepted": reason, "files": found})
    out = "Accepted without a review: %s for %s. Say in your reply which files were not reviewed, and why." \
        % (pack, count(len(found), "file"))
    if left_out:
        out += "\nLeft out, because this pack does not gate them: " + ", ".join(map(quote, left_out))
    return out


COMMANDS = {"review": cmd_review, "record": cmd_record, "pause": cmd_pause, "accept": cmd_accept}


def run_command(name, arguments):
    try:
        text, stream, code = COMMANDS[name](arguments), sys.stdout, 0
    except (Refused, files.InvalidGate, files.UnsafeInbox, files.NoKey) as error:
        text, stream, code = "%s: %s" % (NAME, error), sys.stderr, 1
    except Exception as error:
        text, stream, code = "%s: %s failed: %s" % (NAME, name, error), sys.stderr, 1
    stream.buffer.write((text + "\n").encode("utf-8", "replace"))
    return code


def main(arguments):
    if arguments and arguments[0] in COMMANDS:
        return run_command(arguments[0], arguments[1:])
    if len(arguments) == 2 and arguments[0] in CONFIG_DIRS and arguments[1] in HOOKS:
        return run_hook(*arguments)
    sys.stderr.write(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
