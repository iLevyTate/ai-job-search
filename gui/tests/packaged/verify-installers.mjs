// Exercise the final installer payload on an ephemeral release runner.
// Never install over a developer's copy of Desk.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, mkdirSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { extractFile } from "@electron/asar";
import { parse } from "yaml";

const { RUNNER_TEMP, RUNNER_ENVIRONMENT, GITHUB_ACTIONS } = process.env;
assert.equal(GITHUB_ACTIONS, "true");
assert.equal(RUNNER_ENVIRONMENT, "github-hosted");
const temp = mkdtempSync(join(RUNNER_TEMP, "desk-test-"));
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const prefix = "JobSearchDesk-" + pkg.version;
const [channel, artifact] = {
  win32: ["latest.yml", prefix + "-win-x64.exe"],
  darwin: ["latest-mac.yml", prefix + "-mac-arm64.zip"],
  linux: ["latest-linux.yml", prefix + "-linux-x86_64.AppImage"],
}[process.platform];
const release = resolve("release");
const file = join(release, artifact);
const metadata = parse(readFileSync(join(release, channel), "utf8"));
const hash = createHash("sha512");
for await (const chunk of createReadStream(file)) hash.update(chunk);
const sha512 = hash.digest("base64");
assert.equal(metadata.version, pkg.version);
assert.equal(metadata.path, artifact);
assert.equal(metadata.sha512, sha512);
const expected = { url: artifact, sha512, size: statSync(file).size };
if (process.platform === "linux") {
  const footer = [];
  for await (const chunk of createReadStream(file, { start: expected.size - 4 })) footer.push(chunk);
  expected.blockMapSize = Buffer.concat(footer).readUInt32BE();
  assert.ok(expected.blockMapSize > 0 && expected.blockMapSize < expected.size - 4);
}
assert.deepEqual(metadata.files, [expected]);
console.log("Verified updater metadata and checksum for", artifact);

const run = (cmd, args) => execFileSync(cmd, args, {
  cwd: temp, timeout: 120_000, windowsHide: true, stdio: ["ignore", "ignore", "inherit"],
});
let executable;
let archive;
if (process.platform === "win32") {
  const target = join(temp, "installed");
  // NSIS requires /D last. Silent install leaves the first launch to Playwright.
  run(file, ["/S", "/D=" + target]);
  executable = join(target, "JobSearchDesk.exe");
  archive = join(target, "resources", "app.asar");
  assert.ok(statSync(join(release, prefix + "-win-x64-portable.exe")).size > 0);
} else if (process.platform === "darwin") {
  const mount = join(temp, "mount");
  const bundle = pkg.productName + ".app";
  const app = join(temp, bundle);
  mkdirSync(mount);
  run("hdiutil", ["attach", join(release, prefix + "-mac-arm64.dmg"), "-readonly", "-nobrowse", "-mountpoint", mount]);
  try {
    run("ditto", [join(mount, bundle), app]);
  } finally {
    run("hdiutil", ["detach", mount]);
  }
  executable = join(app, "Contents", "MacOS", pkg.productName);
  archive = join(app, "Contents", "Resources", "app.asar");
  // The updater offers the ZIP. Check that it contains the same application.
  run("ditto", ["-x", "-k", file, join(temp, "zip")]);
  const zipArchive = join(temp, "zip", bundle, "Contents", "Resources", "app.asar");
  assert.ok(readFileSync(archive).equals(readFileSync(zipArchive)), "DMG and ZIP content differs");
} else {
  run(file, ["--appimage-extract"]);
  executable = join(temp, "squashfs-root", pkg.name);
  archive = join(temp, "squashfs-root", "resources", "app.asar");
}

if (process.platform !== "darwin") {
  const feed = parse(readFileSync(join(archive, "..", "app-update.yml"), "utf8"));
  assert.equal(feed.provider, "github");
  assert.equal(feed.owner, "iLevyTate");
  assert.equal(feed.repo, "ai-job-search");
}
const installed = JSON.parse(extractFile(archive, "package.json").toString());
assert.equal(installed.version, pkg.version);
assert.equal(installed.name, pkg.name);
const renderer = join("public", "dist", "desk.js");
assert.ok(extractFile(archive, renderer).equals(readFileSync(renderer)), "Stale renderer in installer");
console.log("Testing first launch from", executable);

const cli = createRequire(import.meta.url).resolve("@playwright/test/cli");
const args = [process.execPath, cli, "test", "--config", "tests/electron/playwright.config.mjs", "--grep", "a new user"];
if (process.platform === "linux") args.unshift("xvfb-run", "-a");
execFileSync(args[0], args.slice(1), {
  stdio: "inherit",
  env: {
    ...process.env,
    JOB_SEARCH_E2E_EXECUTABLE: executable,
    JOB_SEARCH_UPDATE_FAKE: "1",
    JOB_SEARCH_UPDATE_FAKE_CHANNEL: "idle",
    JOB_SEARCH_UPDATE_CURRENT: pkg.version,
  },
});
