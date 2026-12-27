// Starts the server from the package that npm users install. The other tests
// import from the checkout, where dev dependencies and unpublished files are
// present, so they can pass while the published server fails to start.
//
// Needs a build and a warm npm cache:
//   npm ci && npm run build && node test/packed-server.mjs
//
// Not named *.test.mjs, so `npm test` does not run it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const run = (command, args, cwd) =>
  execFileSync(command, args, { cwd, stdio: "inherit", timeout: 120_000 });
const timeout = { timeout: 10_000 };

// Preloaded into the server. It reads Airbnb's robots.txt on startup, so answer
// that locally and refuse every other fetch.
const offlineFetch = `
globalThis.fetch = async (input) => {
  const url = String(input);
  if (url.endsWith("/robots.txt")) return new Response("User-agent: *\\nAllow: /\\n");
  throw new Error("network access is disabled in this test: " + url);
};
`;

// Outside the checkout, so nothing resolves from the checkout's node_modules.
const work = mkdtempSync(join(tmpdir(), "packed-server-"));
let client;
let serverExited;
try {
  run("npm", ["pack", "--ignore-scripts", "--pack-destination", work], root);
  const [tarball] = readdirSync(work);
  run("tar", ["-xzf", tarball], work);

  const installed = join(work, "package");
  copyFileSync(join(root, "package-lock.json"), join(installed, "package-lock.json"));
  run("npm", ["ci", "--offline", "--ignore-scripts", "--omit=dev", "--no-audit", "--no-fund"], installed);

  const preload = join(work, "offline-fetch.mjs");
  writeFileSync(preload, offlineFetch);
  const { bin, version } = readJson(join(installed, "package.json"));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", pathToFileURL(preload).href, join(installed, bin["mcp-server-airbnb"])],
    cwd: installed,
    stderr: "pipe",
  });
  let serverLog = "";
  transport.stderr.on("data", (chunk) => (serverLog += chunk));
  // A failed connect() closes the transport without waiting for the server to
  // exit. Wait for it, or this process can end first and leave the server running.
  serverExited = new Promise((resolve) => (transport.onclose = resolve));
  client = new Client({ name: "packed-server-check", version: "1.0.0" });

  // Lists the tools but never calls one.
  try {
    await client.connect(transport, timeout);
    const { tools } = await client.listTools(undefined, timeout);
    const manifest = readJson(join(root, "manifest.json"));
    assert.deepEqual(
      tools.map((tool) => tool.name).sort(),
      manifest.tools.map((tool) => tool.name).sort(),
    );
    assert.equal(client.getServerVersion().version, version);
  } catch (error) {
    console.error(`Packaged server output:\n${serverLog}`);
    throw error;
  }
  console.log(`Packaged server ${version} started and listed the manifest's tools.`);
} finally {
  await client?.close();
  await serverExited;
  rmSync(work, { recursive: true, force: true });
}
