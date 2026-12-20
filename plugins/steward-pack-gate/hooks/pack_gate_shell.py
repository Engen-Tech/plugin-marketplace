"""Reading a shell command without running it: which commands it holds, which
paths it names, and whether it runs one of the gate file's `before` commands.

Stdlib only, python3.9+.
"""

import os
import re
import shlex
from collections import namedtuple

# words: the command and its arguments. targets: files named by redirects.
# inner: the commands inside its `$(...)` and backticks.
Command = namedtuple("Command", "words targets inner")

_ASSIGNMENT_RE = re.compile(r"[A-Za-z_]\w*\+?=")
_REDIRECT_RE = re.compile(r"<<<|<<-?|&>>?|[<>][>&|]?")
_KEYWORDS = {"if", "then", "else", "elif", "while", "until", "do", "!", "{"}
# Commands that only run another command, with their options that take a value.
_WRAPPERS = {
    "env": {"-u", "--unset", "-C", "--chdir"},
    "sudo": {"-u", "-g", "-h", "-p", "-C", "-D", "-R", "-T", "-U", "-r", "-t"},
    "time": {"-f", "-o"},
    "bash": {"-o", "-O"},
    "sh": {"-o"},
    "command": set(),
    "exec": {"-a"},
    "nohup": set(),
    "setsid": set(),
    "nice": {"-n", "--adjustment"},
    "stdbuf": {"-i", "-o", "-e", "--input", "--output", "--error"},
    "timeout": {"-k", "-s", "--kill-after", "--signal"},
    "xargs": {"-a", "-d", "-E", "-I", "-L", "-n", "-P", "-s"},
}
_HEREDOCS = ("heredoc", "heredoc-tabs")
_GIT_OPTIONS_WITH_VALUE = {"-C", "-c", "--git-dir", "--work-tree", "--namespace"}


class Unfinished(ValueError):
    """A quote or a substitution is never closed, or they nest too deeply."""


def parse(text):
    """The commands in a shell call, in order. Comments, single quotes and
    quoted here-documents are plain text; `$(...)` and backticks are read
    everywhere else, as a shell does."""
    try:
        return _parse(text, 0, None)[0]
    except RecursionError:
        raise Unfinished


def _parse(text, i, closer):
    """The commands up to `closer` (")", "`" or None for the end of the text),
    and the position after it."""
    commands, words, targets, inner, heredocs = [], [], [], [], []
    word = None       # the word being read, or None between words
    expecting = None  # what the next word is: a redirect "target" or a "heredoc" end
    quoted = False    # whether a part of the word is quoted
    depth, size = 0, len(text)

    def end_word():
        nonlocal word, expecting, quoted
        if word is not None:
            if expecting is None:
                words.append(word)
            elif expecting == "target":
                targets.append(word)
            else:
                heredocs.append((word, expecting == "heredoc-tabs", quoted, inner))
            word = expecting = None
        quoted = False

    def end_command():
        nonlocal words, targets, inner, expecting
        end_word()
        expecting = None
        if words or targets:
            commands.append(Command(words, targets, inner))
            words, targets, inner = [], [], []

    while i < size:
        c = text[i]
        if c == closer and not depth:
            end_command()
            return commands, i + 1
        if text.startswith("\\\n", i):
            i += 2
        elif c == "\\":
            word, quoted = (word or "") + text[i + 1:i + 2], True
            i += 2
        elif c == "'":
            end = text.find("'", i + 1)
            if end < 0:
                raise Unfinished
            word, quoted = (word or "") + text[i + 1:end], True
            i = end + 1
        elif c == '"':
            part, found, i = _expanded(text, i + 1, '"', expecting in _HEREDOCS)
            word, quoted = (word or "") + part, True
            inner += found
        elif text.startswith("$'", i):
            match = re.compile(r"\$'((?:[^'\\]|\\.)*)'", re.S).match(text, i)
            if not match:
                raise Unfinished
            word, quoted = (word or "") + re.sub(r"\\(.)", r"\1", match.group(1), flags=re.S), True
            i = match.end()
        elif c in "$`" or (word is None and text.startswith("((", i)):
            end = _end_of_arithmetic(text, i) if c != "`" else None
            if end is None and c == "(":
                depth += 1
                end_command()
                i += 1
                continue
            found, end = ([], end) if end else _substitution(text, i)
            word = (word or "") + _stand_in(text[i:end], expecting in _HEREDOCS)
            inner += found
            i = end
        elif c == "#" and word is None:
            end = text.find("\n", i)
            i = size if end < 0 else end
        elif c == "\n":
            end_command()
            i += 1
            for end_line, tabs, plain, owner in heredocs:
                body, i = _heredoc(text, i, end_line, tabs)
                if not plain:
                    try:
                        owner += _expanded(body, 0, None)[1]
                    except Unfinished:
                        pass
            heredocs = []
        elif c in "<>" or text.startswith("&>", i):
            if word is not None and word.isdigit():
                word = None  # a file descriptor number
            end_word()
            match = _REDIRECT_RE.match(text, i)
            expecting = {"<<": "heredoc", "<<-": "heredoc-tabs"}.get(match.group(0), "target")
            i = match.end()
        elif c in ";&|()":
            depth += {"(": 1, ")": -1}.get(c, 0) if depth or c == "(" else 0
            end_command()
            i += 1
        elif c.isspace():
            end_word()
            i += 1
        else:
            word = (word or "") + c
            i += 1
    if closer:
        raise Unfinished
    end_command()
    return commands, i


def _substitution(text, i):
    """The commands in the `$(...)` or backticks at `i`, and where it ends.
    Any other `$` is one plain character."""
    if text[i] == "`":
        return _parse(text, i + 1, "`")
    return _parse(text, i + 2, ")") if text.startswith("$(", i) else ([], i + 1)


def _stand_in(text, keep):
    """What a word holds for a `$...` or backticks. Of a substitution only an
    empty one is left: its commands are read already, and `eval` reads the word
    again. The end word of a here-document is never expanded, so it is kept."""
    is_substitution = text[0] == "`" or (text.startswith("$(") and not _end_of_arithmetic(text, 0))
    return "$()" if is_substitution and not keep else text


def _expanded(text, i, closer, keep=False):
    """Text in which only `$`, backticks and backslashes are special: its
    plain form, the commands inside it, and the position after `closer`."""
    part, inner = "", []
    while i < len(text):
        c = text[i]
        if c == closer:
            return part, inner, i + 1
        if c == "\\":
            part += "" if text[i + 1:i + 2] == "\n" else text[i + 1:i + 2]
            i += 2
        elif c in "$`":
            end = _end_of_arithmetic(text, i) if c == "$" else None
            found, end = ([], end) if end else _substitution(text, i)
            part += _stand_in(text[i:end], keep)
            inner += found
            i = end
        else:
            part += c
            i += 1
    if closer:
        raise Unfinished
    return part, inner, i


def _end_of_arithmetic(text, start):
    """Where `$((...))` or `((...))` ends, or None when it is not one."""
    if not text.startswith(("$((", "(("), start):
        return None
    depth = 0
    for i in range(text.index("(", start), len(text)):
        if text[i] == "(":
            depth += 1
        elif text[i] == ")":
            depth -= 1
            if depth == 0:
                return i + 1 if text[i - 1] == ")" else None
    return None


def _heredoc(text, i, end_line, tabs):
    """The body of a here-document that starts at `i`, and where it ends."""
    start = i
    while i < len(text):
        line_start = i
        end = text.find("\n", i)
        end = len(text) if end < 0 else end
        line = text[i:end]
        i = min(end + 1, len(text))
        if (line.lstrip("\t") if tabs else line) == end_line:
            return text[start:line_start], i
    return text[start:], i


def _bare(words):
    """The command itself, without what may stand in front of it."""
    i = 0
    while i < len(words):
        options = _WRAPPERS.get(os.path.basename(words[i]))
        if words[i] in _KEYWORDS or _ASSIGNMENT_RE.match(words[i]):
            i += 1
        elif options is not None:
            name = os.path.basename(words[i])
            i = _skip_options(words, i + 1, options)
            if name == "timeout":
                i += 1  # the duration
        else:
            break
    words = words[i:]
    if words and os.path.basename(words[0]) == "git":
        words = ["git"] + words[_skip_options(words, 1, _GIT_OPTIONS_WITH_VALUE):]
    return words


def _skip_options(words, i, with_value):
    while i < len(words) and len(words[i]) > 1 and words[i].startswith("-"):
        i += 2 if words[i] in with_value else 1
    return i


def _cd_folder(words):
    """The folder a `cd` goes to, "" when it cannot be told, or None when the
    command is not a `cd`."""
    if not words or words[0] != "cd":
        return None
    return next((w for w in words[1:] if not w.startswith("-")), "")


def _inner(command):
    """The groups of commands that run inside a command: its substitutions,
    and the text that it gives to `eval`. Raises Unfinished."""
    words = _bare(command.words)
    return [command.inner] + ([parse(" ".join(words[1:]))] if words[:1] == ["eval"] else [])


def resolve(folder, path):
    try:
        path = os.path.expanduser(path)
    except ValueError:  # a NUL in a user name
        pass
    return os.path.join(folder, path)


def _exists(path):
    try:
        return os.path.lexists(path)
    except ValueError:
        return False


def folders_and_paths(commands, cwd):
    """Every folder the call moves to, and every path it may name."""
    folders, paths, here = [cwd], [], cwd
    for command in commands:
        try:
            groups = _inner(command)
        except Unfinished:
            groups = [command.inner]
        for group in groups:
            inner_folders, inner_paths = folders_and_paths(group, here)
            folders += inner_folders
            paths += inner_paths
        target = _cd_folder(_bare(command.words))
        if target:
            here = resolve(here, target)
            folders.append(here)
        for word in command.words + command.targets:
            for part in {word, word.partition("=")[2]}:
                for folder in {cwd, here}:
                    path = resolve(folder, part)
                    # A plain word is a path only when there is such a file.
                    if part and ("/" in part or part.startswith(("~", "..")) or _exists(path)):
                        paths.append(path)
    return folders, paths


def find_before(text, names, root, cwd):
    """"alone" when the call runs one of the named commands with at most a
    `cd` in front, "combined" when something else runs first, else None. Text
    that cannot be read is "combined" when it holds every word of a name."""
    if not names:
        return None
    wanted = []
    for name in names:
        try:
            wanted.append(_bare(shlex.split(name)) or name.split())
        except ValueError:
            wanted.append(name.split())
    try:
        return _find(parse(text), wanted, root, cwd, True)
    except (Unfinished, RecursionError):
        held = any(all(os.path.basename(word) in text for word in name) for name in wanted)
        return "combined" if held else None


def _find(commands, wanted, root, here, only_cd):
    found = None
    for command in commands:
        words = _bare(command.words)
        hit = any(_is_command(words, name, root, here) for name in wanted)
        hit = ("alone" if only_cd else "combined") if hit else None
        # A command's own substitutions do not count as run before it.
        for result in [hit] + [_find(group, wanted, root, here, only_cd) for group in _inner(command)]:
            if result == "combined":
                return result
            found = found or result
        target = _cd_folder(words)
        only_cd = only_cd and target is not None
        here = resolve(here, target) if target else here
    return found


def _is_command(words, name, root, here):
    if len(words) < len(name) or words[1:len(name)] != name[1:]:
        return False
    word, wanted = words[0], name[0]
    if "/" not in wanted:
        return os.path.basename(word) == wanted
    if os.path.normpath(word) == os.path.normpath(wanted):
        return True
    try:
        return "/" in word and os.path.realpath(resolve(here, word)) == os.path.realpath(resolve(root, wanted))
    except (OSError, ValueError):
        return False
