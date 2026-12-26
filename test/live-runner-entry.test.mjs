// Offline: runs a copy of test-extension.js next to a stub server that rejects
// every request. A runner that starts must report that and exit 1; one that
// skips itself exits 0.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const RUNNER = new URL("../test-extension.js", import.meta.url);
const STUB = `
import { createInterface } from "node:readline";
createInterface({ input: process.stdin }).on("line", (line) => {
  console.log(JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(line).id, error: { message: "stub" } }));
});
`;

// realpath: the macOS temp directory is itself behind a symlink.
const root = realpathSync(mkdtempSync(join(tmpdir(), "live-runner-")));
after(() => rmSync(root, { recursive: true, force: true }));

function checkout(name) {
  const dir = join(root, name);
  mkdirSync(join(dir, "dist"), { recursive: true });
  copyFileSync(RUNNER, join(dir, "test-extension.js"));
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
  writeFileSync(join(dir, "dist", "index.js"), STUB);
  return dir;
}

const run = (...args) => spawnSync(process.execPath, args, { cwd: root, encoding: "utf8", timeout: 20_000 });

const plain = checkout("plain");
symlinkSync(plain, join(root, "link"), "junction");

for (const [name, entry] of [
  ["a plain path", join(plain, "test-extension.js")],
  ["a path with a space", join(checkout("with space"), "test-extension.js")],
  ["a non-ASCII path", join(checkout("zażółć"), "test-extension.js")],
  ["a symlinked directory", join(root, "link", "test-extension.js")],
  ["a path without the extension", join(plain, "test-extension")],
]) {
  test(`the runner starts from ${name}`, () => {
    const { status, stdout, stderr } = run(entry);
    assert.match(stdout, /Starting MCP server/);
    assert.match(stderr, /initialize failed: stub/);
    assert.equal(status, 1);
  });
}

const importer = join(root, "importer.mjs");
const code = 'await import("./plain/test-extension.js"); console.log("imported");';
writeFileSync(importer, code);

for (const [name, args] of [
  ["another script", [importer]],
  ["no script path", ["--input-type=module", "-e", code]],
  ["a script path that does not exist", ["--input-type=module", "-e", code, join(root, "missing.js")]],
]) {
  test(`importing the runner starts nothing with ${name}`, () => {
    const { status, stdout, stderr } = run(...args);
    assert.deepEqual({ status, stdout, stderr }, { status: 0, stdout: "imported\n", stderr: "" });
  });
}
