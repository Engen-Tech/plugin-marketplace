"""Everything the gate keeps in files: the repo's gate file, the fingerprints
of gated files, what a session has seen, settled versions, and the inbox that
the agent's commands write to.

Stdlib only, python3.9+.
"""

import fnmatch
import hashlib
import hmac
import json
import os
import re
import secrets
import stat
import tempfile
import time

GATE_FILE = os.path.join(".steward", "pack-gate.json")
INBOX = os.path.join(".steward", "inbox")
SKIP_FOLDERS = {
    ".git", ".hg", ".svn", ".steward", "node_modules", ".venv", "venv", "__pycache__",
    ".tox", ".mypy_cache", ".pytest_cache", ".ruff_cache",
}
DAY = 86400
PACK_NAME_RE = re.compile(r"(?=.{1,64}\Z)[a-z0-9]+(-[a-z0-9]+)*-stack-pack\Z")
# The files this plugin makes, by kind. It never reads or deletes any other.
TEMP = r"\.tmp-\w+"
OPEN_LIST = r"open-[0-9a-f]{12}\.txt"
OWN_NAMES = {
    "inbox": re.compile(r"(?:(?:ticket|record|pause|accept)-[0-9a-f]{12}\.json|%s|%s)\Z" % (OPEN_LIST, TEMP)),
    "sessions": re.compile(r"(?:[\w.-]*--[0-9a-f]{16}\.json|%s|%s)\Z" % (OPEN_LIST, TEMP), re.A),
    "settled": re.compile(r"(?:[0-9a-f]{64}\.json|%s)\Z" % TEMP),
}
# A file written this recently can change again without a new date.
FRESH_NS = 2 * 10**9


def digest(data):
    return hashlib.sha256(data).hexdigest()


def write_text(path, text, replace=True):
    """Write through a temp file, so that nobody reads half a file. Without
    `replace`, an existing file wins and the result is False."""
    folder = os.path.dirname(path)
    os.makedirs(folder, exist_ok=True)
    handle, temp = tempfile.mkstemp(prefix=".tmp-", dir=folder)
    try:
        with os.fdopen(handle, "w", encoding="utf-8", errors="surrogateescape") as f:
            f.write(text)
        if not replace:
            try:
                os.link(temp, path)
                return True
            except FileExistsError:
                return False
            except OSError:  # a file system without hard links
                if os.path.exists(path):
                    return False
        os.replace(temp, path)
        return True
    finally:
        remove(temp)


def remove(path):
    try:
        os.remove(path)
        return True
    except OSError:
        return False


def own_files(folder, kind):
    """The regular files in a folder that this plugin made."""
    found = []
    try:
        for name in sorted(os.listdir(folder)):
            path = os.path.join(folder, name)
            if OWN_NAMES[kind].match(name) and is_regular(path):
                found.append(path)
    except OSError:
        pass
    return found


def is_regular(path):
    """True for a file itself, not for a link to one."""
    try:
        return stat.S_ISREG(os.lstat(path).st_mode)
    except (OSError, ValueError):
        return False


def remove_older(paths, days):
    for path in paths:
        try:
            if time.time() - os.lstat(path).st_mtime > days * DAY:
                os.remove(path)
        except OSError:
            pass


# ---------------------------------------------------------------------------
# The gate file
# ---------------------------------------------------------------------------


class InvalidGate(ValueError):
    def __init__(self, path, version, cause):
        super().__init__("%s is not valid: %s" % (path, cause))
        self.version = version


# Two stars next to something else in the same name.
INSIDE_RE = re.compile(r"(?<=[^/])\*\*|\*\*(?=[^/])")


def _clean(pattern):
    pattern = re.sub(r"^!?(\./|/)*", "", re.sub(r"\*{3,}", "**", pattern))
    return pattern + "**" if pattern.endswith("/") else pattern


def _globs(pattern):
    """The globs that a pattern stands for. Two stars inside a name cross
    folders too, so a**b means a*b or a*/**/*b."""
    plain = [_clean(pattern)]
    while INSIDE_RE.search(plain[0]):
        plain = [INSIDE_RE.sub(new, p, count=1) for p in plain for new in ("*", "*/**/*")]
    return [Glob(p.split("/")) for p in plain]


class Glob:
    """One pattern, matched name by name. One regular expression for the whole
    path would take exponential time when wildcards repeat."""

    def __init__(self, names):
        if names[-1] == "**":
            names = names + ["*"]
        self._fixed = [name for name in names if "*" not in name and "?" not in name]
        self._parts = [None if name == "**" else re.compile(fnmatch.translate(name.replace("[", "[[]"))).match
                       for name in names]

    def match(self, names):
        if not self._parts[-1](names[-1]) or any(name not in names for name in self._fixed):
            return False  # most paths end here, which keeps a large tree fast
        at = {0}  # how many names the parts so far can have used up
        for part in self._parts:
            if part is None:
                at = set(range(min(at), len(names) + 1))
            else:
                at = {i + 1 for i in at if i < len(names) and part(names[i])}
            if not at:
                return False
        return len(names) in at


class Patterns:
    """The `files` list of one pack."""

    def __init__(self, files):
        self.files = files
        self._match = [g for f in files if f[0] != "!" for g in _globs(f)]
        self._exclude = [g for f in files if f[0] == "!" for g in _globs(f)]

    def match(self, path):
        names = path.split("/")
        return any(g.match(names) for g in self._match) and not any(g.match(names) for g in self._exclude)


class Gate:
    def __init__(self, root, data):
        self.root = root
        self.hard = data["mode"] == "hard"
        self.packs = {name: Patterns(pack["files"]) for name, pack in data["packs"].items()}
        self.before = data.get("before", [])

    def packs_for(self, path):
        return [name for name, patterns in self.packs.items() if patterns.match(path)]


def _is_text_list(value):
    return isinstance(value, list) and all(isinstance(v, str) and v.strip() for v in value)


def _shown(value):
    """Text from a gate file, made safe to repeat in a message."""
    return json.dumps(value)[:60]


def _unknown_key(data, known):
    return next(("unknown key " + _shown(key) for key in data if key not in known), None)


def _problem(data):
    """What is wrong with a gate file, or None."""
    if not isinstance(data, dict):
        return "it must be a JSON object"
    problem = _unknown_key(data, ("mode", "packs", "before"))
    if problem:
        return problem
    if data.get("mode") not in ("soft", "hard"):
        return '"mode" must be "soft" or "hard"'
    packs = data.get("packs")
    if not isinstance(packs, dict) or not packs:
        return '"packs" must be an object that names at least one pack'
    for name, pack in packs.items():
        if not PACK_NAME_RE.match(name):
            return ("the pack name %s must be lowercase words joined by hyphens, end in -stack-pack and have at "
                    "most 64 characters" % _shown(name))
        where = 'in pack "%s": ' % name
        if not isinstance(pack, dict):
            return where + 'it must be an object with a "files" list'
        problem = _unknown_key(pack, ("files",))
        if problem:
            return where + problem
        files = pack.get("files")
        if not _is_text_list(files) or "!" in files or all(f[0] == "!" for f in files):
            return where + '"files" must be a list of patterns, with at least one that does not start with "!"'
        wrong = next((f for f in files if len(INSIDE_RE.findall(_clean(f))) > 4), None)
        if wrong:
            return where + "** stands more than four times inside a name in %s" % _shown(wrong)
    if "before" in data and not _is_text_list(data["before"]):
        return '"before" must be a list of commands'
    return None


def load_gate(root):
    """The repo's gate, or None when its file is gone. Raises InvalidGate."""
    path = os.path.join(root, GATE_FILE)
    try:
        with open(path, "rb") as f:
            raw = f.read()
    except FileNotFoundError:
        return None
    except OSError as error:
        raise InvalidGate(path, "unreadable", error.strerror or "it cannot be read")
    try:
        data = json.loads(raw.decode("utf-8-sig"))
        problem = _problem(data)
    except (ValueError, RecursionError) as error:
        problem = "it is not JSON (%s)" % error
    if problem:
        raise InvalidGate(path, digest(raw), problem)
    return Gate(root, data)


_roots = {}  # folder: the nearest folder at or above it that has a gate file


def find_root(path):
    """The nearest folder at or above `path` that has a gate file."""
    try:
        folder = os.path.realpath(path)
    except (OSError, ValueError, RecursionError):
        return None
    passed = []
    while folder not in _roots:
        passed.append(folder)
        parent = os.path.dirname(folder)
        if os.path.isfile(os.path.join(folder, GATE_FILE)):
            _roots[folder] = folder
        elif parent == folder:
            _roots[folder] = None
        else:
            folder = parent
    _roots.update(dict.fromkeys(passed, _roots[folder]))
    return _roots[folder]


# ---------------------------------------------------------------------------
# Fingerprints
# ---------------------------------------------------------------------------


def fingerprint(path, cached=None):
    """[size, date, hash] of a regular file, or None when it cannot be read.
    The hash is taken over from `cached` when size and date are the same."""
    try:
        info = os.stat(path)
        if not stat.S_ISREG(info.st_mode):
            return None
        if cached and cached[:2] == [info.st_size, info.st_mtime_ns]:
            return cached
        sha = hashlib.sha256()
        with open(path, "rb") as f:
            for block in iter(lambda: f.read(1 << 20), b""):
                sha.update(block)
    except OSError:
        return None
    settled_date = time.time_ns() - info.st_mtime_ns > FRESH_NS
    return [info.st_size, info.st_mtime_ns if settled_date else None, sha.hexdigest()]


def scan(gate, cached, start=""):
    """{path: fingerprint} of every gated file, or of those below `start`.
    A folder with a gate file of its own is left to that file."""
    found, folders = {}, [start]
    while folders:
        folder = folders.pop()
        try:
            with os.scandir(os.path.join(gate.root, folder)) as listing:
                entries = list(listing)
        except OSError:
            continue
        if folder and any(e.name == ".steward" for e in entries) \
                and os.path.isfile(os.path.join(gate.root, folder, GATE_FILE)):
            continue
        for entry in entries:
            path = folder + "/" + entry.name if folder else entry.name
            try:
                if entry.is_dir(follow_symlinks=False):
                    if entry.name not in SKIP_FOLDERS:
                        folders.append(path)
                    continue
            except OSError:
                continue
            if gate.packs_for(path):
                mark = fingerprint(entry.path, cached.get(path))
                if mark:
                    found[path] = mark
    return found


# ---------------------------------------------------------------------------
# State: what each session has seen, and which versions are settled
# ---------------------------------------------------------------------------


class Session:
    """What one session knows about one gated folder.

    base: per pack, the hashes the session started from.
    files: the fingerprints at the last finish.
    open: per pack, the files that were open at the last finish.
    patterns: per pack, the `files` list that the two above belong to.
    asked: versions that `soft` mode has asked about.
    told: the version of an invalid gate file that was reported.
    blocks: finishes blocked in this turn.
    """

    FIELDS = {"base": dict, "files": dict, "open": dict, "patterns": dict, "asked": list,
              "told": str, "blocks": int}

    def __init__(self, path, root, data=None):
        self.path, self.root = path, root
        for name, kind in self.FIELDS.items():
            setattr(self, name, data[name] if data else kind())

    def save(self, replace=True):
        data = {name: getattr(self, name) for name in self.FIELDS}
        text = json.dumps(self.root) + "\n" + json.dumps(data, separators=(",", ":")) + "\n"
        return write_text(self.path, text, replace)

    def look(self, gate):
        """The files as they are now, and the open ones per pack."""
        now = scan(gate, self.files)
        self._add_new_patterns(gate, now)
        return now

    def _add_new_patterns(self, gate, now):
        """Files that only a new pattern brings in count as already there."""
        for pack, patterns in gate.packs.items():
            old = self.patterns.get(pack)
            if old == patterns.files:
                continue
            old = Patterns(old or [])
            self._start_from(pack, [mark[2] for path, mark in now.items()
                                    if patterns.match(path) and not old.match(path)])
        self.patterns = {pack: patterns.files for pack, patterns in gate.packs.items()}

    def _start_from(self, pack, hashes):
        self.base[pack] = sorted(set(self.base.get(pack, [])).union(hashes))

    def find_open(self, gate, now, store):
        """{pack: {path: hash}} of the versions that nobody has settled."""
        base = {pack: set(hashes) for pack, hashes in self.base.items()}
        found = {}
        for path, mark in sorted(now.items()):
            for pack in gate.packs_for(path):
                if mark[2] not in base.get(pack, ()) and not store.is_settled(pack, mark[2]):
                    found.setdefault(pack, {})[path] = mark[2]
        return found

    def reopen(self, gate):
        """After a closed session is resumed: files that changed meanwhile are
        the new starting point, and files that were open stay open."""
        before = self.files
        now = self.look(gate)
        for pack, patterns in gate.packs.items():
            still_open = self.open.get(pack, {})
            hashes = set(still_open.values())
            self._start_from(pack, [
                mark[2] for path, mark in now.items()
                if patterns.match(path) and mark[2] != before.get(path, [None] * 3)[2]
                and path not in still_open and mark[2] not in hashes])
        self.files = now


class Store:
    def __init__(self, env):
        base = env.get("XDG_STATE_HOME") or os.path.join(os.path.expanduser("~"), ".local", "state")
        self.folder = os.path.join(base, "steward-pack-gate")
        self.sessions = os.path.join(self.folder, "sessions")
        self.settled = os.path.join(self.folder, "settled")
        self.key_file = os.path.join(self.folder, "key")
        self.ignored = []  # names of inbox files without a valid signature

    # -- the key that marks inbox files as this machine's own

    def make_key(self):
        # First without replacing, so that of two first sessions one key wins.
        # What is then still no key is damaged.
        for replace in (False, True):
            try:
                self._key()
                return
            except NoKey:
                try:
                    write_text(self.key_file, secrets.token_hex(32), replace=replace)
                except OSError:
                    return  # the commands will say that there is no key

    def _key(self):
        try:
            with open(self.key_file, encoding="utf-8") as f:
                key = f.read()
        except (OSError, ValueError) as error:
            raise NoKey("cannot read %s (%s): its hooks have not run on this machine, or a sandbox hides the file"
                        % (self.key_file, getattr(error, "strerror", None) or "damaged"))
        if not re.fullmatch(r"[0-9a-f]{64}", key):
            raise NoKey("%s is damaged: the next session makes a new one" % self.key_file)
        return key.encode()

    def _mac(self, name, data):
        """The proof that a command on this machine wrote this file. A file that
        came with the repo cannot have it."""
        text = json.dumps([name, data])
        return hmac.new(self._key(), text.encode(), hashlib.sha256).hexdigest()

    def post(self, root, name, data):
        """Write a signed file to the inbox."""
        data = json.dumps(data)
        return put_in_inbox(root, name, json.dumps({"data": data, "mac": self._mac(name, data)}) + "\n")

    def read_post(self, path):
        """The content of an inbox file that `post` wrote, or {}."""
        post, name = read_json(path), os.path.basename(path)
        data, mac = post.get("data"), post.get("mac")
        try:
            if isinstance(data, str) and isinstance(mac, str) and hmac.compare_digest(
                    mac.encode("utf-8", "replace"), self._mac(name, data).encode()):
                return json.loads(data)
        except NoKey:
            pass
        self.ignored.append(name)
        return {}

    # -- sessions

    def _prefix(self, session_id):
        return re.sub(r"[^A-Za-z0-9_.-]", "_", session_id)[:120] + "--"

    def session_path(self, session_id, root):
        name = digest(os.fsencode(root))[:16] + ".json"
        return os.path.join(self.sessions, self._prefix(session_id) + name)

    def roots(self, session_id):
        """Every gated folder this session has touched."""
        prefix, found = self._prefix(session_id), []
        for path in own_files(self.sessions, "sessions"):
            name = os.path.basename(path)
            if name.startswith(prefix) and re.match(r"[0-9a-f]{16}\.json\Z", name[len(prefix):]):
                try:
                    with open(path, encoding="utf-8") as f:
                        root = json.loads(f.readline())
                except (OSError, ValueError):
                    continue
                if isinstance(root, str):
                    found.append(root)
        return found

    def is_known(self, session_id, root):
        return os.path.exists(self.session_path(session_id, root))

    def load(self, session_id, root):
        """The session's state for a folder. The first call stores the files
        as they are; it never replaces what another call has stored."""
        path = self.session_path(session_id, root)
        session = self._read(path, root)
        if session:
            return session
        session = Session(path, root)
        try:
            gate = load_gate(root)
            session.files = session.look(gate) if gate else {}
        except InvalidGate:
            pass
        if not session.save(replace=False):
            stored = self._read(path, root)
            if stored:
                return stored
            session.save()  # what was there is damaged
        return session

    def _read(self, path, root):
        try:
            with open(path, encoding="utf-8") as f:
                f.readline()
                data = json.loads(f.readline())
            if all(isinstance(data[name], kind) for name, kind in Session.FIELDS.items()):
                return Session(path, root, data)
        except (OSError, ValueError, KeyError, TypeError):
            pass
        return None

    # -- settled versions

    def _settled_path(self, pack, sha):
        return os.path.join(self.settled, digest(os.fsencode(pack + "\0" + sha)) + ".json")

    def is_settled(self, pack, sha):
        return os.path.exists(self._settled_path(pack, sha))

    def empty_inbox(self, root):
        """Move reviewed and accepted versions out of the inbox."""
        self.make_key()
        if inbox_problem(root):
            return
        own = own_files(os.path.join(root, INBOX), "inbox")
        for path in own:
            if not os.path.basename(path).startswith(("record-", "accept-")):
                continue
            data = self.read_post(path)
            files = data.get("files")
            if isinstance(data.get("pack"), str) and isinstance(files, dict):
                for file, sha in files.items():
                    if isinstance(sha, str) and re.match(r"[0-9a-f]{64}\Z", sha):
                        entry = {k: v for k, v in data.items() if k != "files"}
                        entry.update(sha256=sha, file=os.path.join(root, file))
                        write_text(self._settled_path(data["pack"], sha), json.dumps(entry) + "\n")
            remove(path)
        remove_older(own, 1)

    def take_pauses(self, root):
        """The reasons of every pause in the inbox, which are used up by this."""
        reasons = []
        for path in [] if inbox_problem(root) else own_files(os.path.join(root, INBOX), "inbox"):
            if os.path.basename(path).startswith("pause-"):
                reason = self.read_post(path).get("reason")
                if remove(path) and isinstance(reason, str):
                    reasons.append(reason)
        return reasons

    def clean(self):
        remove_older(own_files(self.settled, "settled"), 90)
        remove_older(own_files(self.sessions, "sessions"), 30)


# ---------------------------------------------------------------------------
# The inbox
# ---------------------------------------------------------------------------


def read_json(path):
    """The JSON object in a file, or {}."""
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError, RecursionError):
        return {}
    return data if isinstance(data, dict) else {}


class UnsafeInbox(OSError):
    pass


class NoKey(OSError):
    pass


def inbox_problem(root):
    """Why the inbox must not be used, or None. A link in its place could
    lead to files that have nothing to do with the gate."""
    for name in (os.path.dirname(INBOX), INBOX):
        path = os.path.join(root, name)
        try:
            if not stat.S_ISDIR(os.lstat(path).st_mode):
                return "%s must be a real folder, not a link or a file" % path
        except FileNotFoundError:
            return None
        except OSError as error:
            return "%s cannot be used: %s" % (path, error.strerror)
    return None


def put_in_inbox(root, name, text):
    problem = inbox_problem(root)
    if problem:
        raise UnsafeInbox(problem)
    inbox = os.path.join(root, INBOX)
    ignore = os.path.join(inbox, ".gitignore")
    if not os.path.lexists(ignore):
        write_text(ignore, "*\n")
    path = os.path.join(inbox, name)
    write_text(path, text)
    return path
