// temp@0.9.4 in electron-winstaller calls rimraf 2 with a callback or .sync.
// These are literal temporary paths. Never expand patterns during cleanup.
// Remove this adapter when the builder drops the old temp dependency.
const { rm, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { basename, dirname, resolve } = require("node:path");

function options(path, { maxBusyTries }) {
  // electron-winstaller only creates si-* directories directly under tmpdir().
  if (dirname(path) !== resolve(tmpdir()) || !basename(path).startsWith("si-")) {
    throw new Error("Unexpected installer temporary path");
  }
  return { recursive: true, force: true, maxRetries: maxBusyTries };
}

module.exports = (path, opts, done) => rm(path, options(path, opts), done);
module.exports.sync = (path, opts) => rmSync(path, options(path, opts));
