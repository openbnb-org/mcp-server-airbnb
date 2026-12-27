// Offline: runs a copy of test-extension.js next to a stub server that rejects
// every request. A runner that starts must report that and exit 1; one that
// skips itself exits 0.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const RUNNER = readFileSync(new URL("../test-extension.js", import.meta.url), "utf8");
const STUB = `
import { createInterface } from "node:readline";
createInterface({ input: process.stdin }).on("line", (line) => {
  console.log(JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(line).id, error: { message: "stub" } }));
});
`;

// realpath: the macOS temp directory is itself behind a symlink.
const temp = realpathSync(mkdtempSync(join(tmpdir(), "live-runner-")));
after(() => rmSync(temp, { recursive: true, force: true }));

const run = (cwd, ...args) => spawnSync(process.execPath, args, { cwd, encoding: "utf8", timeout: 20_000 });

// Older Node 22 and 24 releases have no import.meta.main, so test without it too.
for (const [label, source] of [
  ["", RUNNER],
  [" (no import.meta.main)", RUNNER.replaceAll("import.meta.main", "undefined")],
]) {
  const root = join(temp, label ? "without-main" : "as-is");

  function checkout(name) {
    const dir = join(root, name);
    mkdirSync(join(dir, "dist"), { recursive: true });
    writeFileSync(join(dir, "test-extension.js"), source);
    writeFileSync(join(dir, "package.json"), '{"type":"module"}');
    writeFileSync(join(dir, "dist", "index.js"), STUB);
    return dir;
  }

  const plain = checkout("plain");
  symlinkSync(plain, join(root, "link"), "junction");

  for (const [name, entry] of [
    ["a plain path", join(plain, "test-extension.js")],
    ["a relative path", join("plain", "test-extension.js")],
    ["a path with a space", join(checkout("with space"), "test-extension.js")],
    ["a non-ASCII path", join(checkout("zażółć"), "test-extension.js")],
    ["a symlinked directory", join(root, "link", "test-extension.js")],
    ["a path without the extension", join(plain, "test-extension")],
  ]) {
    test(`the runner starts from ${name}${label}`, () => {
      const { status, stdout, stderr } = run(root, entry);
      assert.match(stdout, /Starting MCP server/);
      assert.match(stderr, /initialize failed: stub/);
      assert.equal(status, 1);
    });
  }

  const code = `await import("${pathToFileURL(join(plain, "test-extension.js"))}"); console.log("imported");`;
  const importer = join(root, "importer.mjs");
  writeFileSync(importer, code);
  // Holds an unrelated file with the runner's name; root holds none.
  const other = join(root, "other");
  mkdirSync(other);
  writeFileSync(join(other, "test-extension.js"), "");

  const evaluate = ["--input-type=module", "-e", code];
  for (const [name, cwd, args] of [
    ["another script", root, [importer]],
    ["no script path", root, evaluate],
    ["a script path that does not exist", root, [...evaluate, join(root, "missing.js")]],
    ["a relative argument that does not exist", root, [...evaluate, "./test-extension.js"]],
    ["a relative argument naming another file", other, [...evaluate, "./test-extension.js"]],
  ]) {
    test(`importing the runner starts nothing with ${name}${label}`, () => {
      const { status, stdout, stderr } = run(cwd, ...args);
      assert.deepEqual({ status, stdout, stderr }, { status: 0, stdout: "imported\n", stderr: "" });
    });
  }
}
