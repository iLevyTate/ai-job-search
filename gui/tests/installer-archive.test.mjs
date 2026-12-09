import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
