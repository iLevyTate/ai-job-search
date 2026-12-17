/**
 * Create a job-search folder for the installable desk. Prefer git. If git is
 * missing (common after a Start Menu launch), download the public zip instead.
 */
import { execFile, execFileSync, spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { cp, mkdtemp, rename, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { get as httpsGet } from "node:https";
import { pipeline } from "node:stream/promises";
import { commandLooksInstalled, isJobSearchWorkspace, resolveCommand, withClaudePath } from "./claude.mjs";
import { TEMPLATE_REPO, templateArchiveRoot, templateArchiveUrl } from "./defaults.mjs";

const execFileAsync = promisify(execFile);
const IS_WIN = process.platform === "win32";

export function gitSearchDirs(env = process.env) {
  const dirs = [];
  if (IS_WIN) {
    const pf = env.ProgramFiles || "C:\\Program Files";
    const pf86 = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    dirs.push(join(pf, "Git", "cmd"), join(pf86, "Git", "cmd"));
    if (env.LOCALAPPDATA) dirs.push(join(env.LOCALAPPDATA, "Programs", "Git", "cmd"));
  }
  dirs.push("/usr/bin", "/opt/homebrew/bin", "/usr/local/bin");
  return dirs;
}

export function resolveGit(env = process.env) {
  const extra = gitSearchDirs(env).join(delimiter);
  const merged = { ...env, PATH: extra ? `${extra}${delimiter}${env.PATH || ""}` : env.PATH };
  try {
    const found = execFileSync(IS_WIN ? "where" : "which", ["git"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      env: merged,
      cwd: homedir(),
      windowsHide: true,
    })
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const preferred = found.find((line) => /\.exe$/i.test(line)) || found[0];
    if (preferred && existsSync(preferred)) return preferred;
  } catch {
    // Packaged Electron often has a PATH that never saw Git for Windows.
  }
  for (const dir of gitSearchDirs(env)) {
    for (const name of IS_WIN ? ["git.exe", "git"] : ["git"]) {
      const path = join(dir, name);
      if (existsSync(path)) return path;
    }
  }
  return "";
}

function downloadFile(url, dest) {
  const signal = AbortSignal.timeout(120_000);
  return new Promise((resolve, reject) => {
    const follow = (href, hops = 0) => {
      if (hops > 6) {
        reject(new Error("Download failed: too many redirects."));
        return;
      }
      httpsGet(href, { signal, headers: { "User-Agent": "JobSearchDesk" } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          try {
            const next = new URL(res.headers.location, href);
            if (next.protocol !== "https:") throw new Error("Download redirected to an insecure address.");
            follow(next, hops + 1);
          } catch (error) {
            reject(error);
          }
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`Download failed (${res.statusCode}). Check your network and try again.`));
          return;
        }
        pipeline(res, createWriteStream(dest), { signal }).then(resolve, reject);
      }).on("error", reject);
    };
    follow(url);
  });
}

async function moveDir(from, to) {
  try {
    await rename(from, to);
  } catch (err) {
    if (err.code !== "EXDEV") throw err;
    await cp(from, to, { recursive: true });
    await rm(from, { recursive: true, force: true });
  }
}

/** Single-quote a value for PowerShell so $, backticks, and spaces stay literal. */
export function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

async function extractZip(zip, dest) {
  if (IS_WIN) {
    await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-Command", `Expand-Archive -LiteralPath ${psQuote(zip)} -DestinationPath ${psQuote(dest)} -Force`],
      { windowsHide: true, timeout: 120000 },
    );
    return;
  }
  await execFileAsync("unzip", ["-o", zip, "-d", dest], { timeout: 120000 });
}

async function cloneWithGit(dest, env = process.env) {
  const git = resolveGit(env);
  if (!git) return { error: "git-missing" };
  try {
    await execFileAsync(git, ["clone", "--depth", "1", TEMPLATE_REPO, dest], {
      env: { ...env, PATH: `${gitSearchDirs(env).join(delimiter)}${delimiter}${env.PATH || ""}` },
      timeout: 180000,
      windowsHide: true,
    });
    return { ok: true };
  } catch (err) {
    return { error: err.stderr?.toString().trim() || err.message || "git clone failed" };
  }
}

async function downloadTemplate(dest) {
  const scratch = await mkdtemp(join(tmpdir(), "desk-template-"));
  const zip = join(scratch, "template.zip");
  try {
    await downloadFile(templateArchiveUrl(), zip);
    const unpacked = join(scratch, "unpacked");
    await extractZip(zip, unpacked);
    const inner = join(unpacked, templateArchiveRoot());
    if (!existsSync(inner)) {
      return { error: "The downloaded framework zip did not contain the expected folder." };
    }
    await moveDir(inner, dest);
    return { ok: true };
  } catch (err) {
    return { error: err.message || "Could not download the public framework." };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

// Git and Node print their failures for developers; the first-run screen
// shows this text to someone who has never opened a terminal.
export function humanWorkspaceError(raw) {
  const text = String(raw || "");
  if (/ENOTFOUND|ETIMEDOUT|ECONNRESET|ECONNREFUSED|aborted|Could not resolve host|unable to access|network|EAI_AGAIN/i.test(text)) {
    return "Desk could not reach the internet to download its files. Check your connection and try again.";
  }
  if (/EACCES|EPERM|Permission denied/i.test(text)) {
    return "Desk is not allowed to write in that place. Pick a folder inside your home folder, such as Documents.";
  }
  if (/ENOSPC/i.test(text)) return "There is not enough free disk space to download the files.";
  if (!text) return "The download did not finish. Try again.";
  return `The download did not finish. Try again. (${text.split("\n")[0].slice(0, 160)})`;
}

export async function createWorkspace(dest, env = process.env) {
  if (existsSync(dest)) {
    if (isJobSearchWorkspace(dest)) return { ok: true };
    let entries = null;
    try {
      entries = readdirSync(dest);
    } catch {
      entries = null;
    }
    // An empty folder the person made themselves is fine to fill.
    if (!entries || entries.length) {
      return { error: `${dest} already exists and was not created by Job Search Desk. Pick an empty place, or open the folder Desk made earlier.` };
    }
  }

  let staging;
  try {
    mkdirSync(dirname(dest), { recursive: true });
    staging = await mkdtemp(join(dirname(dest), ".desk-download-"));
    const clone = join(staging, "clone");
    const archive = join(staging, "archive");
    const cloned = await cloneWithGit(clone, env);
    let prepared = clone;
    if (!cloned.ok) {
      const downloaded = await downloadTemplate(archive);
      if (!downloaded.ok) return {
        error: cloned.error === "git-missing"
          ? downloaded.error
          : humanWorkspaceError(`${cloned.error} ${downloaded.error || ""}`.trim()),
      };
      prepared = archive;
    }
    if (!isJobSearchWorkspace(prepared)) return { error: "The downloaded folder is incomplete. Try again." };
    if (existsSync(dest)) {
      if (isJobSearchWorkspace(dest)) return { ok: true };
      // Remove an empty placeholder only. A concurrent download or a file
      // someone added while Desk was fetching stays untouched.
      rmdirSync(dest);
    }
    await rename(prepared, dest);
    return { ok: true };
  } catch (error) {
    if (isJobSearchWorkspace(dest)) return { ok: true };
    if (error.code === "ENOTEMPTY" || error.code === "EEXIST") {
      return { error: "The destination contains files. Open that folder or choose an empty location." };
    }
    return { error: humanWorkspaceError(error.message) };
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true }).catch(() => {});
  }
}

const COMMON_WORKSPACE_NAMES = ["ai-job-search"];

export function platformLabel(platform = process.platform) {
  if (platform === "win32") return "Windows";
  if (platform === "darwin") return "macOS";
  if (platform === "linux") return "Linux";
  return "this";
}

function formatList(items) {
  if (items.length <= 1) return items[0] || "";
  if (items.length === 2) return `${items[0]} or ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, or ${items[items.length - 1]}`;
}

function addParent(parents, dir, label) {
  if (!dir || parents.some((item) => item.dir === dir)) return;
  parents.push({ dir, label });
}

/**
 * Usual clone locations for this OS build. Windows, Mac, and Linux installers
 * each get their own list so first-run names folders people actually use.
 */
export function workspaceLocationPlan(platform = process.platform, home = homedir(), env = process.env) {
  const parents = [];
  const slash = platform === "win32" ? "\\" : "/";

  if (platform === "win32") {
    addParent(parents, join(home, "Documents", "GitHub"), `Documents${slash}GitHub`);
    addParent(parents, join(home, "Documents"), "Documents");
    addParent(parents, join(home, "source", "repos"), `source${slash}repos`);
    addParent(parents, join(home, "Desktop"), "Desktop");
  } else if (platform === "darwin") {
    addParent(parents, join(home, "Documents", "GitHub"), "Documents/GitHub");
    addParent(parents, join(home, "Developer"), "Developer");
    addParent(parents, join(home, "Documents"), "Documents");
    addParent(parents, join(home, "Projects"), "Projects");
    addParent(parents, join(home, "src"), "src");
    addParent(parents, join(home, "Desktop"), "Desktop");
  } else {
    if (env.XDG_DOCUMENTS_DIR) addParent(parents, env.XDG_DOCUMENTS_DIR, "Documents");
    addParent(parents, join(home, "Documents", "GitHub"), "Documents/GitHub");
    addParent(parents, join(home, "Documents"), "Documents");
    addParent(parents, join(home, "src"), "src");
    addParent(parents, join(home, "Projects"), "Projects");
    addParent(parents, join(home, "code"), "code");
    addParent(parents, env.XDG_DESKTOP_DIR || join(home, "Desktop"), "Desktop");
  }

  return { platform, parents };
}

export function defaultBrowseDir(home = homedir(), platform = process.platform, env = process.env) {
  for (const { dir } of workspaceLocationPlan(platform, home, env).parents) {
    if (existsSync(dir)) return dir;
  }
  return home;
}

export function workspaceScanParents(home = homedir(), platform = process.platform, env = process.env) {
  return workspaceLocationPlan(platform, home, env)
    .parents
    .map((item) => item.dir)
    .filter((dir) => existsSync(dir));
}

export const NOT_A_WORKSPACE_TEXT = "That folder was not created by Job Search Desk. Pick the folder Desk made earlier, or choose Start a new job search to create one.";

export function existingWorkspaceHint(home = homedir(), platform = process.platform, env = process.env) {
  const labels = [...new Set(workspaceLocationPlan(platform, home, env).parents.map((item) => item.label))];
  const browse = defaultBrowseDir(home, platform, env);
  return `First time here? Choose Start a new job search. Already have a Job Search Desk folder? On ${platformLabel(platform)}, Desk looks in ${formatList(labels)}; the folder picker starts in ${browse}.`;
}

export function openFolderHint(home = homedir(), platform = process.platform, env = process.env) {
  return `Opens the folder picker in ${defaultBrowseDir(home, platform, env)}`;
}

export function sameWorkspace(left, right) {
  if (!left || !right) return false;
  const a = resolve(left);
  const b = resolve(right);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export function findExistingWorkspaces(home = homedir(), platform = process.platform, env = process.env) {
  const found = [];
  const seen = new Set();
  const add = (root) => {
    if (!root || seen.has(root) || !isJobSearchWorkspace(root)) return;
    seen.add(root);
    found.push({ root, name: basename(root) });
  };

  const parents = workspaceLocationPlan(platform, home, env).parents.map((item) => item.dir);
  for (const name of COMMON_WORKSPACE_NAMES) {
    add(join(home, name));
    for (const parent of parents) add(join(parent, name));
  }
  for (const parent of parents) {
    if (!existsSync(parent)) continue;
    add(parent);
    try {
      for (const entry of readdirSync(parent, { withFileTypes: true })) {
        if (entry.isDirectory()) add(join(parent, entry.name));
      }
    } catch {
      // Skip folders we cannot read.
    }
  }
  return found;
}

/**
 * Pointer both the installable Desk and `node gui/server.mjs --cli` read.
 * Job files stay in the repo. This file only remembers which repo.
 */
export function sharedStateDir(home = homedir(), platform = process.platform, env = process.env) {
  if (platform === "win32") {
    return join(env.APPDATA || join(home, "AppData", "Roaming"), "ai-job-search");
  }
  if (platform === "darwin") {
    return join(home, "Library", "Application Support", "ai-job-search");
  }
  return join(env.XDG_CONFIG_HOME || join(home, ".config"), "ai-job-search");
}

export function sharedWorkspacePath(home = homedir(), platform = process.platform, env = process.env) {
  return join(sharedStateDir(home, platform, env), "workspace.json");
}

function pointerFiles(home = homedir(), platform = process.platform, env = process.env, extra = []) {
  return [sharedWorkspacePath(home, platform, env), join(home, ".ai-job-search", "workspace.json"), ...extra];
}

export function readSharedWorkspace(home = homedir(), platform = process.platform, env = process.env, extraPointers = []) {
  for (const file of pointerFiles(home, platform, env, extraPointers)) {
    try {
      const data = JSON.parse(readFileSync(file, "utf8"));
      if (isJobSearchWorkspace(data.root)) return data.root;
    } catch {
      // Missing or stale pointer.
    }
  }
  return "";
}

export function writeSharedWorkspace(root, home = homedir(), platform = process.platform, env = process.env) {
  if (!isJobSearchWorkspace(root)) {
    return { error: NOT_A_WORKSPACE_TEXT };
  }
  const dir = sharedStateDir(home, platform, env);
  mkdirSync(dir, { recursive: true });
  writeFileSync(sharedWorkspacePath(home, platform, env), `${JSON.stringify({ root }, null, 2)}\n`);
  return { ok: true, root };
}

export function resolveWorkspace({
  explicit = "",
  here = "",
  env = process.env,
  home = homedir(),
  platform = process.platform,
  extraPointers = [],
} = {}) {
  for (const root of [explicit, env.JOB_SEARCH_ROOT, readSharedWorkspace(home, platform, env, extraPointers), here]) {
    if (isJobSearchWorkspace(root)) return root;
  }
  return findExistingWorkspaces(home, platform, env)[0]?.root || "";
}

export function rememberWorkspace(root, home = homedir(), platform = process.platform, env = process.env) {
  return writeSharedWorkspace(root, home, platform, env);
}

/**
 * spawn() surfaces a missing binary as an async "error" event, not a throw.
 * Probe PATH first so the terminal loop can move on to the next candidate
 * instead of reporting success and leaving an unhandled error behind.
 */
export function hasBinary(bin, env = process.env) {
  try {
    execFileSync(IS_WIN ? "where" : "which", [bin], { env, cwd: homedir(), stdio: "ignore", windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

const NOT_INSTALLED_NOTE = "Claude Code is not installed yet. Open Job Search Desk and it will install it for you.";

/**
 * cmd.exe /k reads the rest of its command line as one command. With no
 * arguments the payload must be the bare path: Node quotes spawn args itself,
 * and a pre-quoted path comes out as \" escapes that cmd.exe cannot parse.
 * With arguments the path has to be quoted (it may contain spaces), so the
 * caller spawns with windowsVerbatimArguments and this string goes through
 * untouched.
 */
export function windowsCliLaunch(command, ready, args = []) {
  if (!ready) return `echo ${NOT_INSTALLED_NOTE}`;
  if (!args.length) return command;
  return [`"${command}"`, ...args].join(" ");
}

/**
 * Quote one word for a POSIX shell. Single quotes take everything literally,
 * so a folder named `$(rm -rf ~)` or one with backticks stays a folder name;
 * JSON-style double quotes let the login shell expand both. A single quote
 * inside ends the quote, adds an escaped quote, and starts the quote again.
 */
export function posixQuote(word) {
  return `'${String(word).replace(/'/g, "'\\''")}'`;
}

/**
 * Open a real terminal window running Claude Code. The Desk never reads or
 * writes that window: whatever Claude Code prints or asks for stays between
 * the person and Anthropic's own program.
 */
export function openClaudeTerminal(root, command, env, { args = [], title = "Job Search CLI", confirmLaunch = false } = {}) {
  function launchResult(child) {
    child.unref();
    if (!confirmLaunch) {
      child.on("error", () => {});
      return { ok: true, root };
    }
    return new Promise((resolve) => {
      const failed = { error: "Could not open the Claude sign-in window.", root };
      // Windows start and macOS osascript report whether they opened the
      // window via their exit status. Linux terminals may stay open.
      const timeout = setTimeout(() => resolve(child.pid ? { ok: true, root } : failed), 3000);
      const finish = (result) => {
        clearTimeout(timeout);
        resolve(result);
      };
      child.once("error", () => finish(failed));
      child.once("exit", (code) => finish(code === 0 ? { ok: true, root } : failed));
    });
  }
  const ready = commandLooksInstalled(command);
  if (process.platform === "win32") {
    const launch = windowsCliLaunch(command, ready, args);
    const verbatim = args.length > 0;
    const spawnArgs = verbatim
      ? ["/c", "start", `"${title}"`, "cmd.exe", "/k", launch]
      : ["/c", "start", title, "cmd.exe", "/k", launch];
    const child = spawn("cmd.exe", spawnArgs, {
      cwd: root,
      env,
      detached: true,
      stdio: "ignore",
      windowsHide: false,
      windowsVerbatimArguments: verbatim,
    });
    return launchResult(child);
  }
  if (process.platform === "darwin") {
    // Terminal runs the script through the login shell, so every word is
    // single-quoted; the JSON.stringify below is AppleScript's own string
    // syntax for the osascript argument, not shell quoting.
    const script = ready
      ? `cd ${posixQuote(root)} && exec ${[command, ...args].map(posixQuote).join(" ")}`
      : `cd ${posixQuote(root)} && echo ${posixQuote(NOT_INSTALLED_NOTE)}`;
    const child = spawn("osascript", ["-e", `tell application "Terminal" to do script ${JSON.stringify(script)}`], {
      detached: true,
      stdio: "ignore",
    });
    return launchResult(child);
  }
  const argv = ready ? [command, ...args] : ["bash"];
  const terminals = [
    ["x-terminal-emulator", ["-e", ...argv]],
    ["gnome-terminal", ["--working-directory", root, "--", ...argv]],
    ["konsole", ["--workdir", root, "-e", ...argv]],
    ["xterm", ["-e", ...argv]],
  ];
  for (const [bin, terminalArgs] of terminals) {
    if (!hasBinary(bin, env)) continue;
    const child = spawn(bin, terminalArgs, { cwd: root, env, detached: true, stdio: "ignore" });
    return launchResult(child);
  }
  return { error: "Could not open a terminal window on this computer. You can keep working here; nothing is lost." };
}

/**
 * Sign-in runs inside Claude Code's own program, in its own window. The Desk
 * only opens that window and later asks `claude auth status` how it went.
 */
export function openClaudeLogin(root, env = process.env) {
  const runEnv = withClaudePath(env);
  const command = resolveCommand("claude", runEnv);
  if (!commandLooksInstalled(command)) {
    return { error: "Claude Code is not installed yet.", root };
  }
  return openClaudeTerminal(root, command, runEnv, { args: ["auth", "login"], title: "Claude Code sign-in", confirmLaunch: true });
}

export function startCli(root, { inherit = false, env = process.env } = {}) {
  const remembered = rememberWorkspace(root);
  if (remembered.error) return remembered;
  const runEnv = withClaudePath(env);
  const command = resolveCommand("claude", runEnv);
  if (inherit) {
    if (!commandLooksInstalled(command)) {
      return {
        error: "Claude Code is not installed. Install it, then run node gui/server.mjs --cli again. The folder is already saved for Desk.",
        root,
      };
    }
    const useShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(command);
    // cmd.exe /s strips the outer quotes, so an unquoted shim path breaks at
    // the first space (C:\Users\John Smith\...\claude.cmd). Quote it when
    // shelling; quotes would be wrong for a direct spawn.
    const child = spawn(useShell && command.includes(" ") ? `"${command}"` : command, [], {
      cwd: root,
      env: runEnv,
      stdio: "inherit",
      shell: useShell,
    });
    return { ok: true, root, child };
  }
  return openClaudeTerminal(root, command, runEnv);
}
