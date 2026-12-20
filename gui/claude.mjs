/**
 * Locate Claude Code, read its sign-in state, and run the official installer.
 * Sign-in itself is never driven from here: it runs in Claude Code's own
 * window (see openClaudeLogin in workspace.mjs). Used by the desk and the app.
 */
import { execFile, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";
import { CLAUDE_INSTALL_PS1, CLAUDE_INSTALL_SH, DESK_SESSION_NAME } from "./defaults.mjs";
import { chromeEnabled } from "./claude-chrome.mjs";

export { chromeEnabled };

const execFileAsync = promisify(execFile);
const IS_WIN = process.platform === "win32";

export function extraBinDirs(env = process.env) {
  const home = env.HOME || env.USERPROFILE || homedir();
  const dirs = [
    join(home, ".local", "bin"),
    join(home, ".claude", "local"),
    join(home, ".claude", "bin"),
    "/usr/local/bin",
    "/opt/homebrew/bin",
  ];
  if (env.LOCALAPPDATA) {
    dirs.push(
      join(env.LOCALAPPDATA, "claude"),
      join(env.LOCALAPPDATA, "Programs", "claude"),
      join(env.LOCALAPPDATA, "Microsoft", "WinGet", "Links"),
    );
  }
  // Windows npm global shims (`claude.cmd`) live here. Packaged Electron often
  // has a PATH that never saw that folder, so `where claude` misses it.
  if (env.APPDATA) {
    dirs.push(join(env.APPDATA, "npm"));
  }
  if (env.npm_config_prefix) dirs.push(env.npm_config_prefix);
  if (IS_WIN) {
    const systemRoot = env.SystemRoot || env.SYSTEMROOT || "C:\\Windows";
    dirs.push(join(systemRoot, "system32"));
  }
  return dirs;
}

let persistedWindowsPath;
let warmingWindowsPath;

export function warmWindowsPersistedPath() {
  if (!IS_WIN || persistedWindowsPath !== undefined || warmingWindowsPath) return warmingWindowsPath;
  warmingWindowsPath = execFileAsync(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      "[Environment]::GetEnvironmentVariable('Path','User') + ';' + [Environment]::GetEnvironmentVariable('Path','Machine')",
    ],
    { encoding: "utf8", timeout: 8000, windowsHide: true },
  )
    .then(({ stdout }) => {
      persistedWindowsPath = stdout.trim();
    })
    .catch(() => {
      persistedWindowsPath = "";
    });
  return warmingWindowsPath;
}

function windowsPersistedPath() {
  if (!IS_WIN) return "";
  warmWindowsPersistedPath();
  return persistedWindowsPath !== undefined ? persistedWindowsPath : "";
}

/**
 * cmd.exe drops a variable longer than 8191 characters, so %PATH% comes back
 * empty and even `where` stops resolving. The persisted PATH repeats most of
 * the process PATH; keep the first occurrence of each folder.
 */
export function dedupePathEntries(joined) {
  const seen = new Set();
  const kept = [];
  for (const entry of joined.split(delimiter)) {
    if (!entry) continue;
    const key = IS_WIN ? entry.toLowerCase().replace(/[\\/]+$/, "") : entry.replace(/\/+$/, "");
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(entry);
  }
  return kept.join(delimiter);
}

export function withClaudePath(env = process.env) {
  const extras = extraBinDirs(env);
  const persisted = env === process.env ? windowsPersistedPath() : "";
  const parts = [...extras, persisted, env.PATH || ""].filter(Boolean);
  return { ...env, PATH: dedupePathEntries(parts.join(delimiter)) };
}

function candidateNames(name) {
  if (!IS_WIN) return [name];
  // The extensionless npm shim is a Unix script. Spawn it and Windows returns -4058.
  return [`${name}.cmd`, `${name}.exe`, `${name}.bat`, name];
}

function windowsRunnable(found) {
  if (!IS_WIN || /\.(cmd|exe|bat)$/i.test(found)) return found;
  for (const ext of [".cmd", ".exe", ".bat"]) {
    if (existsSync(`${found}${ext}`)) return `${found}${ext}`;
  }
  return found;
}

const commandCache = new Map();

function insideJobSearchWorkspace(candidate) {
  let dir = dirname(candidate);
  let prev;
  while (dir && dir !== prev) {
    if (isJobSearchWorkspace(dir)) return true;
    prev = dir;
    dir = dirname(dir);
  }
  return false;
}

function cachedCommand(name, env) {
  if (env.CLAUDE_BIN && name === "claude") return env.CLAUDE_BIN;

  // `where` spawns a process on every call; cache hits that still exist on disk
  // so each desk message does not pay that cost again.
  if (env === process.env) {
    const hit = commandCache.get(name);
    if (hit && existsSync(hit)) return hit;
    commandCache.delete(name);
  }
}

function lookupOptions(env) {
  return { encoding: "utf8", env: withClaudePath(env), cwd: homedir(), timeout: 5000, windowsHide: true };
}

function commandFromLookup(name, env, stdout) {
  const found = stdout.split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !insideJobSearchWorkspace(line));
  const preferred = found.find((line) => /\.(cmd|exe|bat)$/i.test(line)) || found[0];
  if (preferred) return remember(name, windowsRunnable(preferred), env);

  // Packaged Electron often has a PATH that never saw the Claude installer.
  for (const dir of extraBinDirs(env)) {
    for (const file of candidateNames(name)) {
      const path = join(dir, file);
      if (existsSync(path) && !insideJobSearchWorkspace(path)) return remember(name, windowsRunnable(path), env);
    }
  }
  return name;
}

export function resolveCommand(name, env = process.env) {
  const hit = cachedCommand(name, env);
  if (hit) return hit;
  let stdout = "";
  try {
    stdout = execFileSync(IS_WIN ? "where" : "which", [name], {
      ...lookupOptions(env), stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    // Fall back to the usual installation directories.
  }
  return commandFromLookup(name, env, stdout);
}

// The tools checklist loads alongside sign-in. Waiting synchronously for each
// optional program would block Electron and the HTTP server they share.
export async function resolveToolCommand(name, env = process.env) {
  const hit = cachedCommand(name, env);
  if (hit) return hit;
  const { stdout } = await execFileAsync(IS_WIN ? "where" : "which", [name], lookupOptions(env))
    .catch(() => ({ stdout: "" }));
  return commandFromLookup(name, env, stdout);
}

function remember(name, resolved, env) {
  if (env === process.env && resolved !== name && existsSync(resolved)) {
    commandCache.set(name, resolved);
  }
  return resolved;
}

export function commandLooksInstalled(command) {
  if (!command || command === "claude") return false;
  return existsSync(command);
}

export function needsInstall(health) {
  return Boolean(health) && health.installed === false && !health.error;
}

export function needsLogin(health) {
  return Boolean(health?.installed && health.loggedIn === false && !health.error);
}

export function shouldAutoStartClaude(health) {
  return needsInstall(health) || needsLogin(health);
}

export function parseAuthStatus(raw) {
  const data = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!data || typeof data !== "object") {
    throw new SyntaxError("auth status was not an object");
  }
  return {
    loggedIn: Boolean(data.loggedIn),
    authMethod: typeof data.authMethod === "string" ? data.authMethod : "",
    email: typeof data.email === "string" ? data.email : "",
    subscriptionType: typeof data.subscriptionType === "string" ? data.subscriptionType : "",
    orgName: typeof data.orgName === "string" ? data.orgName : "",
    usesClaudeAi: data.authMethod === "claude.ai",
  };
}

export function isJobSearchWorkspace(root) {
  return Boolean(
    root && existsSync(join(root, "gui", "server.mjs")) && existsSync(join(root, "AGENTS.md")),
  );
}

function useShell(command) {
  return IS_WIN && /\.(cmd|bat)$/i.test(command);
}

/**
 * npm's `claude.cmd` shim just launches a file next to itself (today a native
 * claude.exe). Resolve that target so prompts travel as real argv instead of
 * through cmd.exe, where Node applies no escaping and any `&` or newline in
 * the prompt becomes a command.
 */
export function windowsShimTarget(shim) {
  let content;
  try {
    content = readFileSync(shim, "utf8");
  } catch {
    return "";
  }
  const dir = dirname(shim);
  for (const match of content.matchAll(/"%dp0%([^"]+)"/g)) {
    const target = join(dir, ...match[1].split(/[\\/]/).filter(Boolean));
    if (/[\\/]node\.exe$/i.test(target)) continue;
    if (existsSync(target)) return target;
  }
  return "";
}

export function claudeSpawnPlan(command, platform = process.platform) {
  if (platform === "win32" && /\.(cmd|bat)$/i.test(command)) {
    const target = windowsShimTarget(command);
    if (/\.exe$/i.test(target)) return { file: target, prefixArgs: [], shell: false };
    if (/\.(js|cjs|mjs)$/i.test(target)) {
      return { file: "", prefixArgs: [target], shell: false, viaNode: true };
    }
    // Opaque wrapper: cmd.exe is the only way to run it. Callers keep args safe.
    return { file: command, prefixArgs: [], shell: true };
  }
  return { file: command, prefixArgs: [], shell: false };
}

function nodeRunner(env = process.env) {
  const found = resolveCommand("node", env);
  if (found !== "node" && existsSync(found)) return { file: found, asNode: false };
  // Packaged Electron machines may have no system Node; Electron can be one.
  return { file: process.execPath, asNode: Boolean(process.versions.electron) };
}

export function turnStatusText({ chrome = chromeEnabled(), resuming = false } = {}) {
  if (!chrome) return resuming ? "Continuing with Claude" : "Starting Claude";
  return resuming
    ? `Continuing in the ${DESK_SESSION_NAME} Chrome group`
    : `Opening the ${DESK_SESSION_NAME} Chrome group`;
}

export function closePrintInput(input) {
  input?.end();
}

export function deskSessionPath(root) {
  return join(root, ".claude", "desk-session.json");
}

export function loadDeskSession(root) {
  try {
    const data = JSON.parse(readFileSync(deskSessionPath(root), "utf8"));
    return typeof data.sessionId === "string" && data.sessionId ? data.sessionId : null;
  } catch {
    return null;
  }
}

export function saveDeskSession(root, id) {
  try {
    mkdirSync(join(root, ".claude"), { recursive: true });
    writeFileSync(deskSessionPath(root), `${JSON.stringify({ sessionId: id, name: DESK_SESSION_NAME }, null, 2)}\n`);
    return true;
  } catch {
    return false;
  }
}

export function clearDeskSession(root) {
  try {
    rmSync(deskSessionPath(root), { force: true });
  } catch {
    // A desk without a saved session is already clear.
  }
}

export const MISSING_CLAUDE_TEXT = "Claude Code is not installed on this computer yet. The desk will now show the install and sign-in screen; if it does not, reload this page.";

/** A --resume that dies before Claude's init event means the saved session is stale. */
export function shouldRetryWithoutResume({ code, sawInit, usedResume, retried }) {
  return Boolean(code) && !sawInit && Boolean(usedResume) && !retried;
}

export function exitErrorText(code, stopRequested) {
  if (stopRequested || !code) return null;
  if (code === -4058) return MISSING_CLAUDE_TEXT;
  return `Claude Code stopped before it finished (error ${code}). Send the message again. If it keeps happening, click New chat, or reload this page to check the installation.`;
}

export function buildInteractiveClaudeArgs({ sessionId, permissionMode, name = DESK_SESSION_NAME, chrome = chromeEnabled() } = {}) {
  if (!sessionId || typeof sessionId !== "string") {
    throw new Error("session-id-required");
  }
  const args = ["--resume", sessionId, "--name", name];
  if (!chrome) args.push("--no-chrome");
  if (permissionMode === "autonomous") args.push("--dangerously-skip-permissions");
  return args;
}

export function buildClaudeArgs(prompt, { sessionId = null, chrome = chromeEnabled(), name = DESK_SESSION_NAME } = {}) {
  const args = [chrome ? "--chrome" : "--no-chrome"];
  args.push(
    "--dangerously-skip-permissions",
    "--name",
    name,
    "-p",
    prompt,
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
  );
  if (sessionId) args.push("--resume", sessionId);
  return args;
}

function claudeInvocation(env) {
  const command = resolveCommand("claude", env);
  const plan = claudeSpawnPlan(command);
  // An unresolvable .cmd wrapper would run through cmd.exe with the prompt as
  // a raw argument. Node does not escape argv for shell:true, so a prompt
  // containing & or | would execute as a separate command. Refuse instead.
  if (plan.shell) {
    throw new Error("Claude Code shim is not resolvable. Reinstall Claude Code, or open a terminal and run claude once.");
  }
  const runEnv = withClaudePath(env || process.env);
  if (!plan.viaNode) return { file: plan.file, prefixArgs: plan.prefixArgs, shell: false, env: runEnv };
  const node = nodeRunner(env);
  if (node.asNode) runEnv.ELECTRON_RUN_AS_NODE = "1";
  return { file: node.file, prefixArgs: plan.prefixArgs, shell: false, env: runEnv };
}

export function spawnClaude(args, { cwd, env, detached = false } = {}) {
  const run = claudeInvocation(env);
  return spawn(run.file, [...run.prefixArgs, ...args], {
    cwd,
    env: run.env,
    shell: run.shell,
    windowsHide: true,
    detached,
  });
}

export async function getClaudeHealth(cwd) {
  const claude = resolveCommand("claude");
  const installed = commandLooksInstalled(claude);
  const empty = {
    installed,
    claude: installed ? claude : "",
    loggedIn: false,
    authMethod: "",
    email: "",
    subscriptionType: "",
    orgName: "",
    usesClaudeAi: false,
  };
  if (!installed) return empty;

  try {
    const run = claudeInvocation();
    const { stdout } = await execFileAsync(run.file, [...run.prefixArgs, "auth", "status", "--json"], {
      cwd,
      env: run.env,
      timeout: 20000,
      windowsHide: true,
      shell: run.shell,
    });
    return { ...empty, installed: true, claude, ...parseAuthStatus(stdout) };
  } catch (err) {
    for (const raw of [String(err.stdout || ""), String(err.stderr || "")]) {
      if (raw.trim().startsWith("{")) {
        try {
          return { ...empty, installed: true, claude, ...parseAuthStatus(raw) };
        } catch {
          // Try the other stream before treating status as unknown.
        }
      }
    }
    return {
      ...empty,
      installed: true,
      claude,
      loggedIn: null,
      error: err.message,
    };
  }
}

export function spawnOfficialInstall() {
  if (IS_WIN) {
    return spawn(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", `irm ${CLAUDE_INSTALL_PS1} | iex`],
      { windowsHide: true, env: process.env },
    );
  }
  return spawn("bash", ["-lc", `curl -fsSL ${CLAUDE_INSTALL_SH} | bash`], { env: process.env, detached: true });
}

export function parseClaudeVersion(raw) {
  const match = String(raw ?? "").match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), text: match[0] };
}

export function claudeSupportsDeskRuntime(version) {
  if (!version) return false;
  if (version.major !== 2) return version.major > 2;
  if (version.minor !== 1) return version.minor > 1;
  return version.patch >= 219;
}
