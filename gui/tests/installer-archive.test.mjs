import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const fromBuilder = createRequire(require.resolve("app-builder-lib"));
const fromRebuild = createRequire(fromBuilder.resolve("@electron/rebuild"));

test("installer toolchain can create and extract a prefixed tar archive", async (t) => {
  const tar = fromBuilder("tar");
  const root = await mkdtemp(join(tmpdir(), "desk-installer-tar-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const source = join(root, "source");
  const destination = join(root, "destination");
  const archive = join(root, "fixture.tar");
  const contents = "synthetic installer fixture";
  await mkdir(source);
  await mkdir(destination);
  await writeFile(join(source, "fixture.txt"), contents);

  await tar.create({ file: archive, cwd: source, portable: true, prefix: "package" }, ["."]);
  await tar.extract({ file: archive, cwd: destination, strip: 1 });

  assert.equal(await readFile(join(destination, "fixture.txt"), "utf8"), contents);
});

test("Electron rebuild can load the native build runner", () => {
  const nodeGyp = fromRebuild("node-gyp");
  const runner = nodeGyp();

  assert.equal(typeof runner.parseArgv, "function");
  assert.equal(typeof runner.commands.rebuild, "function");
});

const fromAsar = createRequire(fromBuilder.resolve("@electron/asar"));
const fromSquirrel = createRequire(fromBuilder.resolve("electron-builder-squirrel-windows"));
const fromInstaller = createRequire(fromSquirrel.resolve("electron-winstaller"));

test("installer keeps absolute exclusions under a brace-containing root", async (t) => {
  const { glob } = fromAsar("glob");
  const root = await mkdtemp(join(tmpdir(), "desk-{a,b}-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "include.txt"), "fixture");
  await writeFile(join(root, "exclude.txt"), "excluded");
  assert.deepEqual(await glob("*.txt", { cwd: root, root, ignore: "/exclude.txt" }), ["include.txt"]);
});

test("builder and installer agree on ASAR archives", async (t) => {
  const asar = fromBuilder("@electron/asar");
  const root = await mkdtemp(join(tmpdir(), "desk-asar-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "package.json");
  const archive = join(root, "app.asar");
  await writeFile(source, "{}");
  await asar.createPackageFromStreams(archive, [{
    type: "file",
    path: "package.json",
    unpacked: false,
    stat: await stat(source),
    streamGenerator: () => createReadStream(source),
  }]);
  assert.equal(fromInstaller("@electron/asar").extractFile(archive, "package.json").toString(), "{}");
  assert.equal(typeof fromBuilder("@electron/universal").makeUniversalApp, "function");
});

test("legacy Windows installer cleans literal temp paths in both modes", async (t) => {
  const temp = fromInstaller("temp").track();
  t.after(() => {
    temp.cleanupSync();
    temp.track(false);
  });
  for (const sync of [false, true]) {
    const dir = await temp.mkdir("si-{a,b}-");
    const neighbor = dir.replace("si-{a,b}-", "si-a-");
    await mkdir(neighbor);
    t.after(() => rm(neighbor, { recursive: true, force: true }));
    await writeFile(join(dir, "fixture.txt"), "fixture");
    await writeFile(join(neighbor, "keep.txt"), "keep");
    if (sync) temp.cleanupSync();
    else await temp.cleanup();
    await assert.rejects(stat(dir), { code: "ENOENT" });
    assert.equal(await readFile(join(neighbor, "keep.txt"), "utf8"), "keep");
  }
});

test("installer cleanup refuses unrelated paths", async (t) => {
  const cleanup = createRequire(fromInstaller.resolve("temp"))("rimraf");
  const root = await mkdtemp(join(tmpdir(), "desk-unrelated-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const nested = join(root, "si-nested");
  await mkdir(nested);
  for (const path of [root, nested]) {
    assert.throws(() => cleanup.sync(path, { maxBusyTries: 0 }), /Unexpected installer temporary path/);
  }
  assert.ok((await stat(nested)).isDirectory());
});
