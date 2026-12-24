import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import vm from "node:vm";
import robotsParser from "robots-parser";

// dist/index.js starts the server when imported, so run just the robots.txt code.
const built = readFileSync(new URL("../dist/index.js", import.meta.url), "utf8");
const source = built.slice(
  built.indexOf("let robotsTxtContent"),
  built.indexOf("async function fetchWithUserAgent("),
);
assert.ok(source.startsWith("let robotsTxtContent"), "robots.txt code not found in dist/index.js");

const RULES = "User-agent: *\nDisallow: /private\n";

// Real fetch against a loopback server; the deadline timer is recorded and fired by hand.
async function setup(t, handler, { ignore = false } = {}) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });

  const timers = [];
  const logs = [];
  const headers = Promise.withResolvers();
  let requests = 0;
  const robots = vm.runInNewContext(
    `${source}\n({ fetch: fetchRobotsTxt, allowed: isPathAllowed, content: () => robotsTxtContent })`,
    {
      robotsParser,
      IGNORE_ROBOTS_TXT: ignore,
      BASE_URL: `http://127.0.0.1:${server.address().port}`,
      USER_AGENT: "robots-body-timeout-test",
      Error,
      AbortController,
      log: (level, message, data) => logs.push({ level, message, error: data?.error }),
      fetch: async (...args) => {
        requests += 1;
        const response = await fetch(...args);
        headers.resolve();
        return response;
      },
      setTimeout: (callback, ms) => {
        const timer = { callback, ms, cleared: false };
        timers.push(timer);
        return timer;
      },
      clearTimeout: (timer) => {
        timer.cleared = true;
      },
    },
  );
  return { robots, timers, logs, headers: headers.promise, requests: () => requests };
}

async function settles(promise) {
  let guard;
  const hung = new Promise((_, reject) => {
    guard = setTimeout(() => reject(new Error("body read still pending after the deadline")), 2000);
  });
  try {
    await Promise.race([promise, hung]);
  } finally {
    clearTimeout(guard);
  }
}

function assertOneClearedDeadline(timers) {
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 10000);
  assert.equal(timers[0].cleared, true);
}

test("a body that stalls after the headers is aborted by the 10s deadline", async (t) => {
  const { robots, timers, logs, headers } = await setup(t, (req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.write(RULES); // never ended
  });

  const done = robots.fetch();
  await headers;
  await new Promise(setImmediate); // let it move on to reading the body

  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 10000);
  if (!timers[0].cleared) timers[0].callback(); // a cleared timer never fires
  await settles(done);

  assert.equal(robots.content(), "", "a partial robots.txt must not be kept");
  assert.equal(robots.allowed("/public"), false, "unread rules must not authorize a request");
  assert.equal(logs.at(-1).level, "warn");
  assert.match(logs.at(-1).error, /abort/i);
  assertOneClearedDeadline(timers);
});

// Answers the nth request with the nth handler, repeating the last one.
function inOrder(...handlers) {
  let n = 0;
  return (req, res) => handlers[Math.min(n++, handlers.length - 1)](req, res);
}
const complete = (req, res) => res.end(RULES);
const stalledBody = (req, res) => {
  res.writeHead(200, { "content-type": "text/plain" });
  res.write("User-agent: *\n"); // never ended
};
const unavailable = (req, res) => {
  res.writeHead(503);
  res.end();
};

function assertRulesApply(robots) {
  assert.equal(robots.content(), RULES);
  // Falsy, not false: robots-parser answers undefined for the relative paths the server passes.
  assert.ok(!robots.allowed("/private"));
}

for (const [name, later] of [
  ["a stalled body", null],
  ["an HTTP error", unavailable],
  ["a dropped connection", (req, res) => res.destroy()],
]) {
  test(`${name} keeps rules that a concurrent call loaded`, async (t) => {
    const handlers = later ? [complete, later] : [stalledBody, complete];
    const ctx = await setup(t, inOrder(...handlers));
    const { robots, timers } = ctx;

    if (later) {
      await robots.fetch();
      await robots.fetch();
    } else {
      const first = robots.fetch();
      await ctx.headers;
      await new Promise(setImmediate);
      await robots.fetch();
      assertRulesApply(robots);
      timers[0].callback();
      await settles(first);
    }

    assertRulesApply(robots);
  });
}

test("a retry after a stalled body loads the rules", async (t) => {
  const ctx = await setup(t, inOrder(stalledBody, complete));
  const { robots, timers } = ctx;

  const first = robots.fetch();
  await ctx.headers;
  await new Promise(setImmediate);
  timers[0].callback();
  await settles(first);
  assert.equal(robots.content(), "", "the next tool call retries while content is empty");
  assert.equal(robots.allowed("/public"), false);

  await robots.fetch();
  assertRulesApply(robots);
});

test("a retry that gets an HTTP error after a stalled body allows all paths", async (t) => {
  const ctx = await setup(t, inOrder(stalledBody, unavailable));
  const { robots, timers } = ctx;

  const first = robots.fetch();
  await ctx.headers;
  await new Promise(setImmediate);
  timers[0].callback();
  await settles(first);
  await robots.fetch();

  assert.equal(robots.allowed("/private"), true);
});

test("a deadline that passes before any headers still allows all paths", async (t) => {
  const arrived = Promise.withResolvers();
  const { robots, timers } = await setup(t, () => arrived.resolve());

  const done = robots.fetch();
  await arrived.promise;
  timers[0].callback();
  await settles(done);

  assert.equal(robots.allowed("/private"), true);
});

test("a complete response is stored and the deadline cleared", async (t) => {
  const { robots, timers, logs } = await setup(t, (req, res) => res.end(RULES));

  await robots.fetch();

  assertRulesApply(robots);
  assert.ok(logs.some((entry) => entry.message === "Successfully fetched robots.txt"));
  assertOneClearedDeadline(timers);
});

test("an HTTP error still allows all paths and clears the deadline", async (t) => {
  const { robots, timers, logs } = await setup(t, (req, res) => {
    res.writeHead(503);
    res.end(RULES);
  });

  await robots.fetch();

  assert.equal(robots.content(), "");
  assert.equal(robots.allowed("/private"), true);
  assert.equal(logs.at(-1).error, "HTTP 503: Service Unavailable");
  assertOneClearedDeadline(timers);
});

test("a connection that fails before the headers clears the deadline", async (t) => {
  const { robots, timers, logs } = await setup(t, (req, res) => res.destroy());

  await robots.fetch();

  assert.equal(robots.content(), "");
  assert.equal(robots.allowed("/private"), true);
  assert.equal(logs.at(-1).level, "warn");
  assertOneClearedDeadline(timers);
});

test("a connection that drops during the body clears the deadline", async (t) => {
  const { robots, timers, logs } = await setup(t, (req, res) => {
    res.writeHead(200, { "content-length": "1000" });
    res.write(RULES, () => res.destroy());
  });

  await robots.fetch();

  assert.equal(robots.content(), "");
  assert.equal(robots.allowed("/private"), true);
  assert.equal(logs.at(-1).level, "warn");
  assertOneClearedDeadline(timers);
});

test("--ignore-robots-txt makes no request and starts no timer", async (t) => {
  const { robots, timers, requests } = await setup(t, (req, res) => res.end(RULES), {
    ignore: true,
  });

  await robots.fetch();

  assert.equal(requests(), 0);
  assert.equal(timers.length, 0);
  assert.equal(robots.content(), "");
});
