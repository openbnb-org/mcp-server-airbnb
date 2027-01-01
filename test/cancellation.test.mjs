import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const ROBOTS = "www.airbnb.com/robots.txt";
const photon = (location) => `photon.komoot.io/api/?q=${location}`;
const nominatim = (location) => `nominatim.openstreetmap.org/search?q=${location}`;
const searchPage = (location) => `www.airbnb.com/s/${location}/homes`;
const listingPage = (id) => `www.airbnb.com/rooms/${id}`;

const search = (location) => ({ name: "airbnb_search", arguments: { location } });
const details = (id) => ({ name: "airbnb_listing_details", arguments: { id } });

// Runs in the server process before dist/index.js. Every request is sent to the
// loopback server below, with the real host as the first part of the path.
const preload = (origin) => `
  const { fetch } = globalThis;
  globalThis.fetch = (url, init) => {
    const { host, pathname, search } = new URL(url);
    return fetch(${JSON.stringify(origin)} + "/" + host + pathname + search, init);
  };
`;

const PAGE = `<script id="data-deferred-state-0" type="application/json">${JSON.stringify({
  niobeClientData: [["", { data: { presentation: {
    staysSearch: { results: { searchResults: [], paginationInfo: {} } },
    stayProductDetailPage: { sections: { sections: [] } },
  } } }]],
})}</script>`;

// Photon finds nothing, so that a search goes on to Nominatim.
function answer(request) {
  if (request.startsWith("photon.")) return JSON.stringify({ features: [] });
  if (request.startsWith("nominatim.")) return JSON.stringify([{ boundingbox: ["48", "49", "2", "3"] }]);
  if (request === ROBOTS) return "User-agent: *\nDisallow: /private\n";
  return PAGE;
}

// Starts the server. Each request in `hold` gets part of its answer, and the
// rest only after release().
async function start(t, { hold, env }) {
  const requests = [];
  const waiting = new Map(hold.map((request) => [request, Promise.withResolvers()]));
  const dropped = new Map(hold.map((request) => [request, Promise.withResolvers()]));
  const released = Promise.withResolvers();

  const loopback = createServer(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url, "http://loopback");
    const q = searchParams.get("q");
    const request = pathname.slice(1) + (q ? `?q=${q}` : "");
    requests.push(request);

    // robots.txt fails at startup, so that the first call asks for it again.
    if (request === ROBOTS && requests.length === 1) return res.writeHead(503).end();

    const body = answer(request);
    if (!waiting.has(request)) return res.end(body);
    res.on("close", () => dropped.get(request).resolve(!res.writableFinished));
    res.write(body.slice(0, 10));
    waiting.get(request).resolve();
    await released.promise;
    res.end(body.slice(10));
  });
  await new Promise((resolve) => loopback.listen(0, "127.0.0.1", resolve));

  const script = preload(`http://127.0.0.1:${loopback.address().port}`);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      "--import", `data:text/javascript,${encodeURIComponent(script)}`,
      fileURLToPath(new URL("../dist/index.js", import.meta.url)),
    ],
    env,
    stderr: "pipe",
  });
  let log = "";
  transport.stderr.on("data", (chunk) => { log += chunk; });
  const client = new Client({ name: "cancellation-test", version: "0.0.0" });
  t.after(async () => {
    released.resolve();
    await client.close();
    loopback.closeAllConnections();
    loopback.close();
  });
  await client.connect(transport);

  return {
    client,
    requests,
    release: () => released.resolve(),
    // Whether the server closed a held request by itself.
    wasDropped: (request) => Promise.race([dropped.get(request).promise, delay(2000, false, { ref: false })]),
    // Starts a call and returns a function that cancels it.
    callToCancel(call) {
      const caller = new AbortController();
      const outcome = assert.rejects(client.callTool(call, undefined, { signal: caller.signal }));
      return async () => {
        await Promise.all([...waiting.values()].map(({ promise }) => promise));
        caller.abort("no longer needed");
        await outcome;
        await client.ping(); // Answered after the server has seen the cancellation.
      };
    },
    // A cancelled call gets no reply, so the log shows when its handler has ended.
    async handlersEnded(count) {
      while ((log.match(/Tool call (completed|failed)/g) ?? []).length < count) await delay(20);
    },
  };
}

const LIMIT = { timeout: 20000 };

test("a search cancelled during robots.txt makes no other request, and the rules are kept", LIMIT, async (t) => {
  const server = await start(t, { hold: [ROBOTS] });
  const cancel = server.callToCancel(search("Paris"));
  await cancel();
  server.release();
  await server.handlersEnded(1);
  assert.deepEqual(server.requests, [ROBOTS, ROBOTS]);

  const next = await server.client.callTool(details("1"));
  assert.equal(next.isError, false);
  assert.deepEqual(server.requests.slice(2), [listingPage("1")]);
});

test("a search cancelled during Photon stops there, and another search finishes", LIMIT, async (t) => {
  const server = await start(t, {
    hold: [photon("Paris"), photon("Rome")],
    env: { IGNORE_ROBOTS_TXT: "true" },
  });
  const cancel = server.callToCancel(search("Paris"));
  const other = server.client.callTool(search("Rome"));
  await cancel();
  server.release();
  assert.equal((await other).isError, false);
  await server.handlersEnded(2);
  const requestsFor = (location) => server.requests.filter((request) => request.includes(location));
  assert.deepEqual(requestsFor("Paris"), [photon("Paris")]);
  assert.deepEqual(requestsFor("Rome"), [photon("Rome"), nominatim("Rome"), searchPage("Rome")]);
});

test("a search cancelled during Nominatim does not request the search page", LIMIT, async (t) => {
  const server = await start(t, {
    hold: [nominatim("Paris")],
    env: { IGNORE_ROBOTS_TXT: "true" },
  });
  const cancel = server.callToCancel(search("Paris"));
  await cancel();
  server.release();
  await server.handlersEnded(1);
  assert.deepEqual(server.requests, [photon("Paris"), nominatim("Paris")]);
});

test("cancelling a call drops its page request and no other", LIMIT, async (t) => {
  const server = await start(t, {
    hold: [listingPage("1"), listingPage("2")],
    env: { IGNORE_ROBOTS_TXT: "true" },
  });
  const cancel = server.callToCancel(details("1"));
  const other = server.client.callTool(details("2"));
  await cancel();
  assert.equal(await server.wasDropped(listingPage("1")), true);
  server.release();
  assert.equal((await other).isError, false);
  assert.equal(await server.wasDropped(listingPage("2")), false);
});
