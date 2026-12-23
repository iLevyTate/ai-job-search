#!/usr/bin/env python3
"""Personal/public split guardrails.

Run from anywhere inside a checkout:
  python tools/split_check.py                 drift report (exit 1 on drift)
  python tools/split_check.py --banner        one-line role banner
  python tools/split_check.py --hook pre-commit
  python tools/split_check.py --hook pre-push <remote-name> <url>   (refs on stdin)
  python tools/split_check.py --claude-guard  (Claude Code PreToolUse JSON on stdin)

A tree's role comes from git alone:
  personal  branch is "personal" and a remote named "personal" exists
  public    no remote named "personal", remote.origin.url is iLevyTate/ai-job-search
  unknown   anything else; every guard refuses

Personal identifiers live outside both repos in the Desk's shared state folder
(split-identifiers.txt), one case-insensitive regular expression per line.

Stdlib only.
"""

import os
import re
import subprocess
import sys
from pathlib import Path

PUBLIC_ORIGIN = "iLevyTate/ai-job-search"
PERSONAL_REMOTE = "personal"
GUI_PREFIX = "gui/"
PATTERN_FILE_NAME = "split-identifiers.txt"
SCAN_EXCLUDES = ("gui/node_modules/", "gui/release/", "gui/public/dist/", "gui/public/vendor/")
ALLOWED_TEXT = "iLevyTate/ai-job-search"
# The public repo's own name is never a hit, but only as a whole word: an optional
# ".git" may follow it, while "-personal" or any other word character means a
# different (private) repository and must stay visible to the patterns.
ALLOWED_RE = re.compile(re.escape(ALLOWED_TEXT) + r"(?:\.git)?(?![\w-])", re.IGNORECASE)
BINARY_PROBE_BYTES = 8000

PUBLIC_CHECKOUT_HINT = "the public checkout (ai-job-search-public)"


def git(repo: Path, *args: str, check: bool = True, input: str | None = None) -> str:
    proc = subprocess.run(
        ["git", "-C", str(repo), *args],
        capture_output=True, text=True, encoding="utf-8", errors="replace", input=input,
    )
    if check and proc.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} failed: {proc.stderr.strip()}")
    return proc.stdout


def repo_root(start: Path | None = None) -> Path:
    where = start or Path.cwd()
    return Path(git(where, "rev-parse", "--show-toplevel").strip())


def current_branch(repo: Path) -> str:
    """The checked-out branch name, or "" on a detached HEAD.

    Read through symbolic-ref, which reports the full ref. rev-parse --abbrev-ref
    prints "heads/personal" once a remote-tracking ref shares the name
    (refs/remotes/personal/personal, the normal state after fetching the personal
    remote), which misclassified the real personal checkout as unknown.
    """
    ref = git(repo, "symbolic-ref", "-q", "HEAD", check=False).strip()
    return ref[len("refs/heads/"):] if ref.startswith("refs/heads/") else ref


def detect_role(repo: Path) -> str:
    branch = current_branch(repo)
    remotes = set(git(repo, "remote", check=False).split())
    origin_url = git(repo, "config", "--get", "remote.origin.url", check=False).strip()
    if branch == "personal" and PERSONAL_REMOTE in remotes:
        return "personal"
    if PERSONAL_REMOTE not in remotes and PUBLIC_ORIGIN.lower() in origin_url.lower():
        return "public"
    return "unknown"


def state_dir(platform: str = sys.platform, env=os.environ, home: Path | None = None) -> Path:
    home = home or Path.home()
    if platform.startswith("win"):
        return Path(env.get("APPDATA") or home / "AppData" / "Roaming") / "ai-job-search"
    if platform == "darwin":
        return home / "Library" / "Application Support" / "ai-job-search"
    return Path(env.get("XDG_CONFIG_HOME") or home / ".config") / "ai-job-search"


def pattern_path(env=os.environ) -> Path:
    override = env.get("SPLIT_IDENTIFIERS_FILE")
    return Path(override) if override else state_dir(env=env) / PATTERN_FILE_NAME


def load_patterns(path: Path):
    """None when the file is absent; ValueError naming the line on a bad regex."""
    if not path.exists():
        return None
    patterns = []
    for number, raw in enumerate(path.read_text(encoding="utf-8-sig").splitlines(), start=1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        try:
            patterns.append(re.compile(line, re.IGNORECASE))
        except re.error as err:
            raise ValueError(f"{path}: line {number}: {err}") from None
    return patterns


def excluded(rel_path: str) -> bool:
    rel = rel_path.replace("\\", "/")
    return any(rel.startswith(prefix) for prefix in SCAN_EXCLUDES)


def scan_lines(located_lines, patterns):
    """located_lines: iterable of (location, text). Returns the matching pairs."""
    hits = []
    for location, text in located_lines:
        probe = ALLOWED_RE.sub("", text)
        if any(p.search(probe) for p in patterns):
            hits.append((location, text))
    return hits


HUNK_RE = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@")


def git_bytes(repo: Path, *args: str, input: bytes | None = None) -> bytes:
    proc = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, input=input)
    if proc.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} failed: {proc.stderr.decode('utf-8', 'replace').strip()}")
    return proc.stdout


def staged_paths(repo: Path):
    """Every path touched by the staged change: added, modified, deleted, and both sides of a rename or copy."""
    fields = [f for f in git_bytes(repo, "-c", "core.quotepath=off", "diff", "--cached", "--name-status", "-M", "-z").split(b"\x00") if f]
    paths = []
    index = 0
    while index < len(fields):
        status = fields[index].decode("utf-8", "replace")
        count = 2 if status[:1] in ("R", "C") else 1
        for raw in fields[index + 1:index + 1 + count]:
            paths.append(raw.decode("utf-8", "replace"))
        index += 1 + count
    return paths


def staged_added_lines(repo: Path):
    """Yield (path:line, text) for every added line in the staged diff.

    A "+++ " line is a file header only outside a hunk and directly after a
    "--- " line; inside a hunk it is an added line that starts with "++".
    Renames are not detected here (--no-renames) so a renamed-and-edited file
    shows up as a fresh addition and every line of it is scanned; git appends
    a tab to header paths that contain spaces, which is stripped.
    """
    out = git(repo, "-c", "core.quotepath=off", "diff", "--cached", "--diff-filter=AM", "--no-renames", "-U0", "--no-color", "--no-ext-diff")
    path = None
    line_no = 0
    skip = False
    in_hunk = False
    previous = ""
    for raw in out.splitlines():
        if raw.startswith("diff --git"):
            path = None
            skip = False
            in_hunk = False
        elif not in_hunk and raw.startswith("+++ ") and previous.startswith("--- "):
            path = raw[4:].rstrip("\t")
            path = path[2:] if path.startswith("b/") else path
            skip = excluded(path)
        elif HUNK_RE.match(raw):
            in_hunk = True
            line_no = int(HUNK_RE.match(raw).group(1))
        elif in_hunk and raw.startswith("+") and path:
            if not skip:
                yield (f"{path}:{line_no}", raw[1:])
            line_no += 1
        previous = raw


def _text_lines(path: str, data: bytes):
    """(path:line, text) pairs for a blob, or nothing when it looks binary."""
    if b"\x00" in data:
        return []
    text = data.decode("utf-8", errors="replace")
    return [(f"{path}:{number}", line) for number, line in enumerate(text.splitlines(), start=1)]


def _ref_blobs(repo: Path, ref: str, paths):
    """Yield (path, bytes) for every blob at ref, read through one git cat-file --batch process."""
    request = b"".join(ref.encode("utf-8") + b":" + raw + b"\n" for raw in paths)
    data = git_bytes(repo, "cat-file", "--batch", input=request)
    position = 0
    for raw in paths:
        newline = data.index(b"\n", position)
        header = data[position:newline]
        position = newline + 1
        if header.endswith(b" missing"):
            continue
        _, kind, size = header.rsplit(b" ", 2)
        body = data[position:position + int(size)]
        position += int(size) + 1
        if kind == b"blob":
            yield raw.decode("utf-8", "replace"), body


def _worktree_blobs(repo: Path, paths):
    """Yield (path, bytes) for every regular text file on disk; missing paths and directories are skipped."""
    for raw in paths:
        name = raw.decode("utf-8", "replace")
        full = repo / name
        try:
            if not full.is_file():
                continue
            with open(full, "rb") as handle:
                head = handle.read(BINARY_PROBE_BYTES)
                if b"\x00" in head:
                    continue
                yield name, head + handle.read()
        except OSError:
            continue


def tree_hits(repo: Path, ref, patterns):
    """Scan every text file in a committed tree, or in the working tree when ref is None.

    Returns [(path:line, text)]. Patterns are Python regular expressions, matched in-process.
    """
    if not patterns:
        return []
    if ref is None:
        listing = git_bytes(repo, "ls-files", "-z", "--cached", "--others", "--exclude-standard")
    else:
        listing = git_bytes(repo, "ls-tree", "-r", "-z", "--name-only", ref)
    paths = [raw for raw in listing.split(b"\x00") if raw and not excluded(raw.decode("utf-8", "replace"))]
    names = [raw.decode("utf-8", "replace") for raw in paths]
    hits = scan_lines(zip(names, names), patterns)
    blobs = _worktree_blobs(repo, paths) if ref is None else _ref_blobs(repo, ref, paths)
    for name, data in blobs:
        hits.extend(scan_lines(_text_lines(name, data), patterns))
    return hits


def merge_in_progress(repo: Path) -> bool:
    git_dir = Path(git(repo, "rev-parse", "--git-dir").strip())
    if not git_dir.is_absolute():
        git_dir = repo / git_dir
    return (git_dir / "MERGE_HEAD").exists()


class Outcome:
    """code 0 allows; anything else refuses. message goes to stderr either way when non-empty."""

    def __init__(self, code: int, message: str = ""):
        self.code = code
        self.message = message


UNKNOWN_MESSAGE = (
    "split guard: this checkout's role is unknown, so the action is refused.\n"
    "  personal = branch 'personal' with a remote named 'personal'\n"
    "  public   = remote.origin.url is iLevyTate/ai-job-search and no 'personal' remote\n"
    "Run: python tools/split_check.py   for the full report."
)
NO_PATTERNS_MESSAGE = "split guard: missing or empty identifier file at {path}. Configure private patterns before publishing."


def _format_hits(hits, limit: int = 8) -> str:
    shown = [f"  {loc}: {text.strip()[:100]}" for loc, text in hits[:limit]]
    if len(hits) > limit:
        shown.append(f"  ... and {len(hits) - limit} more")
    return "\n".join(shown)


def hook_pre_commit(repo: Path, role: str, patterns) -> Outcome:
    if role == "unknown":
        return Outcome(1, UNKNOWN_MESSAGE)
    if role == "personal":
        gui = [p for p in staged_paths(repo) if p.replace("\\", "/").startswith(GUI_PREFIX)]
        if gui and not merge_in_progress(repo):
            return Outcome(1, (
                "split guard: Desk source is read-only in the personal checkout. Edit gui/ in "
                f"{PUBLIC_CHECKOUT_HINT}, then bring it here with: git fetch origin && git merge origin/master\n"
                "Staged under gui/:\n" + "\n".join(f"  {p}" for p in gui)
            ))
        return Outcome(0)
    if not patterns:
        return Outcome(1, NO_PATTERNS_MESSAGE.format(path=pattern_path()))
    located = [(p, p) for p in staged_paths(repo)] + list(staged_added_lines(repo))
    hits = scan_lines(located, patterns)
    if hits:
        return Outcome(1, "split guard: personal identifiers in the staged change; this is the public repo.\n" + _format_hits(hits))
    return Outcome(0)


def hook_pre_push(repo: Path, role: str, patterns, remote_name: str, ref_lines) -> Outcome:
    if role == "unknown":
        return Outcome(1, UNKNOWN_MESSAGE)
    if role == "personal":
        if remote_name != PERSONAL_REMOTE:
            return Outcome(1, f"split guard: the personal checkout pushes to the '{PERSONAL_REMOTE}' remote only, not '{remote_name}'.")
        return Outcome(0)
    if remote_name == PERSONAL_REMOTE:
        return Outcome(1, "split guard: the public checkout must not push to the personal remote.")
    if not patterns:
        return Outcome(1, NO_PATTERNS_MESSAGE.format(path=pattern_path()))
    seen = set()
    for line in ref_lines:
        parts = line.split()
        if len(parts) != 4:
            continue
        local_sha = parts[1]
        if set(local_sha) == {"0"} or local_sha in seen:
            continue
        seen.add(local_sha)
        hits = tree_hits(repo, local_sha, patterns)
        if hits:
            return Outcome(1, f"split guard: personal identifiers in the tree of {parts[0]} ({local_sha[:10]}); refusing to push to '{remote_name}'.\n" + _format_hits(hits))
    return Outcome(0)


def _relative_to_repo(repo: Path, file_path: str):
    try:
        return Path(file_path).resolve().relative_to(repo.resolve()).as_posix()
    except (ValueError, OSError):
        return None


def claude_guard(repo: Path, role: str, patterns, payload) -> Outcome:
    """Claude Code PreToolUse: exit 2 blocks the tool call."""
    if role == "unknown":
        return Outcome(2, UNKNOWN_MESSAGE)
    tool_input = payload.get("tool_input") if isinstance(payload, dict) else None
    if not isinstance(tool_input, dict) or not tool_input.get("file_path"):
        return Outcome(0, "split guard: tool input has no file_path; letting it through (git hooks still apply).")
    rel = _relative_to_repo(repo, str(tool_input["file_path"]))
    if rel is None:
        return Outcome(0)
    if role == "personal":
        if rel.startswith(GUI_PREFIX) and not merge_in_progress(repo):
            return Outcome(2, (
                f"split guard: {rel} is Desk source, which is read-only in the personal checkout. "
                f"Edit it in {PUBLIC_CHECKOUT_HINT} and merge origin/master here."
            ))
        return Outcome(0)
    if not patterns:
        return Outcome(2, NO_PATTERNS_MESSAGE.format(path=pattern_path()))
    edits = tool_input.get("edits")
    sources = [tool_input.get("content"), tool_input.get("new_string")]
    sources += [edit.get("new_string") for edit in (edits if isinstance(edits, list) else []) if isinstance(edit, dict)]
    located = [(rel, rel)]
    for text in sources:
        if text:
            located += [(f"{rel}:{n}", line) for n, line in enumerate(str(text).splitlines(), start=1)]
    hits = scan_lines(located, patterns)
    if hits:
        return Outcome(2, "split guard: this is the public checkout and the write contains personal identifiers.\n" + _format_hits(hits))
    return Outcome(0)


def banner(role: str) -> str:
    if role == "personal":
        return "Workspace role: personal (push: personal remote only; gui/ is read-only here, edit it in the public checkout)"
    if role == "public":
        return "Workspace role: public (iLevyTate/ai-job-search; personal identifiers are refused here)"
    return (
        "Workspace role: UNKNOWN (personal = branch 'personal' with a remote named 'personal'; "
        f"public = origin {PUBLIC_ORIGIN} with no 'personal' remote; every split guard refuses)"
    )


def report(repo: Path, role: str) -> Outcome:
    drift = []
    lines = [banner(role), f"Checkout: {repo}"]
    if role == "unknown":
        drift.append("role is unknown (see the banner for the two expected shapes)")
    hooks_path = git(repo, "config", "--get", "core.hooksPath", check=False).strip()
    lines.append(f"core.hooksPath: {hooks_path or '(unset)'}")
    if hooks_path != ".githooks":
        drift.append("core.hooksPath is not .githooks (run python tools/split_setup.py)")
    remotes = set(git(repo, "remote", check=False).split())
    for name in sorted(remotes):
        fetch = git(repo, "config", "--get", f"remote.{name}.url", check=False).strip()
        push = git(repo, "config", "--get", f"remote.{name}.pushurl", check=False).strip() or fetch
        lines.append(f"remote {name}: fetch {fetch} | push {push}")
    if role == "personal":
        origin_push = git(repo, "config", "--get", "remote.origin.pushurl", check=False).strip()
        if origin_push != "DISABLED":
            drift.append("remote.origin.pushurl is not DISABLED")
        head = git(repo, "rev-parse", "--verify", "-q", "origin/master", check=False).strip()
        if not head:
            drift.append("origin/master is not fetched, so gui/ cannot be compared (git fetch origin)")
        else:
            diff = subprocess.run(["git", "-C", str(repo), "diff", "--quiet", "origin/master", "--", "gui"], capture_output=True)
            if diff.returncode != 0:
                drift.append("gui/ differs from origin/master (Desk source is read-only here)")
    if role != "personal" and PERSONAL_REMOTE in remotes:
        drift.append("a 'personal' remote exists but this is not the personal checkout (branch 'personal')")
    ids = pattern_path()
    try:
        patterns = load_patterns(ids)
    except ValueError as err:
        patterns = None
        drift.append(str(err))
    if patterns is None:
        lines.append(f"identifier file: missing ({ids})")
        drift.append(f"identifier file missing at {ids} (run python tools/split_setup.py)")
    else:
        lines.append(f"identifier file: {ids} ({len(patterns)} patterns)")
        if role == "public" and not patterns:
            drift.append("add at least one private identifier pattern before publishing")
        if role == "public" and patterns:
            hits = tree_hits(repo, None, patterns)
            if hits:
                drift.append("personal identifiers in the working tree:\n" + _format_hits(hits))
    if drift:
        lines.append("Drift:")
        lines += [f"  - {item}" for item in drift]
        return Outcome(1, "\n".join(lines))
    lines.append("Split guard: no drift.")
    return Outcome(0, "\n".join(lines))


def _read_stdin() -> str:
    """Stdin as UTF-8 regardless of the console locale (Windows would otherwise decode with cp1252)."""
    buffer = getattr(sys.stdin, "buffer", None)
    if buffer is None:
        return sys.stdin.read()
    return buffer.read().decode("utf-8", errors="replace")


def guard_target(payload, fallback: Path):
    """(repo, role) for the checkout a Claude Code write lands in.

    The target file decides, not the cwd: a session running in one checkout can
    still write into the other. Falls back to the cwd repo when the path is not
    inside any checkout or the lookup fails.
    """
    file_path = None
    if isinstance(payload, dict) and isinstance(payload.get("tool_input"), dict):
        file_path = payload["tool_input"].get("file_path")
    repo = fallback
    if file_path:
        target = Path(str(file_path)).resolve()
        for candidate in (target, *target.parents):
            if candidate.is_dir():
                try:
                    repo = repo_root(candidate)
                except RuntimeError:
                    repo = fallback
                break
    return repo, detect_role(repo)


def main(argv=None) -> int:
    import argparse
    import json

    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="backslashreplace")

    parser = argparse.ArgumentParser(description="Personal/public split guardrails.")
    parser.add_argument("--hook", choices=["pre-commit", "pre-push"])
    parser.add_argument("--claude-guard", action="store_true")
    parser.add_argument("--banner", action="store_true")
    parser.add_argument("hook_args", nargs="*")
    args = parser.parse_args(argv)

    try:
        repo = repo_root()
    except RuntimeError as err:
        print(f"split guard: not inside a git checkout ({err})", file=sys.stderr)
        # Claude Code runs PreToolUse hooks with cwd set to the project directory,
        # so a cwd outside any git checkout means the session is not in either
        # split checkout at all; blocking would break unrelated projects that
        # merely share this hook configuration. Git hooks always run inside a
        # checkout, so for them this branch is a real error.
        return 0 if args.claude_guard else 1
    role = detect_role(repo)

    if args.banner:
        print(banner(role))
        return 0

    try:
        patterns = load_patterns(pattern_path())
    except ValueError as err:
        print(f"split guard: {err}", file=sys.stderr)
        return 2 if args.claude_guard else 1

    if args.hook == "pre-commit":
        outcome = hook_pre_commit(repo, role, patterns)
    elif args.hook == "pre-push":
        remote_name = args.hook_args[0] if args.hook_args else ""
        ref_lines = [line for line in _read_stdin().splitlines() if line.strip()]
        outcome = hook_pre_push(repo, role, patterns, remote_name, ref_lines)
    elif args.claude_guard:
        # Fail closed: any unexpected error while judging a write blocks it.
        try:
            try:
                payload = json.loads(_read_stdin() or "{}")
            except json.JSONDecodeError:
                payload = {}
            target, target_role = guard_target(payload, repo)
            outcome = claude_guard(target, target_role, patterns, payload)
        except Exception as err:  # noqa: BLE001
            outcome = Outcome(2, f"split guard: internal error, blocking the write: {err!r}")
    else:
        outcome = report(repo, role)
        print(outcome.message)
        return outcome.code

    if outcome.message:
        print(outcome.message, file=sys.stderr)
    return outcome.code


if __name__ == "__main__":
    sys.exit(main())
