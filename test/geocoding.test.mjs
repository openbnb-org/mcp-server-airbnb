import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";

// Load the actual geocoder without starting the stdio server or fetching robots.txt.
const source = readFileSync(new URL("../index.ts", import.meta.url), "utf8");
const start = source.indexOf("const PHOTON_TYPE_PRIORITY");
const end = source.indexOf("const PROPERTY_TYPE_IDS", start);
assert.ok(start >= 0 && end > start);
const geocoderSource = stripTypeScriptTypes(source.slice(start, end));
const photon = { features: [{ properties: {
  type: "city", name: "Photon City", extent: [10, 20, 12, 18],
} }] };
const nominatim = [{ boundingbox: ["18", "20", "10", "12"], display_name: "Fallback City, Country" }];

async function fixture(t, replies) {
  const requests = [];
  const timers = new Set();
  const server = createServer((req, res) => {
    const reply = replies[requests.length - 1];
    res.writeHead(reply.status ?? 200, { "Content-Type": "application/json" });
    res.flushHeaders();
    const timer = setTimeout(() => {
      timers.delete(timer);
      res.end(reply.raw ?? JSON.stringify(reply.body));
    }, reply.delay ?? 0);
    timers.add(timer);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    for (const timer of timers) clearTimeout(timer);
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const geocode = runInNewContext(`${geocoderSource}\ngeocodeLocation`, {
    AbortController, AbortSignal, setTimeout, clearTimeout,
    VERSION: "test", log() {},
    fetch(url, options) {
      const target = new URL(url);
      assert.ok(["photon.komoot.io", "nominatim.openstreetmap.org"].includes(target.hostname));
      requests.push({ url: target, options });
      assert.ok(requests.length <= replies.length, "unexpected geocoder request");
      // The real Node fetch reads delayed response bodies exclusively over loopback.
      return fetch(`http://127.0.0.1:${server.address().port}${target.pathname}${target.search}`, options);
    },
  });
  return { geocode, requests };
}

function checkRequests(requests) {
  for (const { url, options } of requests) {
    assert.equal(url.searchParams.get("q"), "Test City");
    assert.equal(url.searchParams.get("limit"), url.hostname === "photon.komoot.io" ? "5" : "1");
    assert.equal(options.headers.Accept, "application/json");
    assert.match(options.headers["User-Agent"], /^mcp-server-airbnb\/test /);
  }
}

test("a stalled Photon body times out and falls back to Nominatim", { timeout: 10000 }, async t => {
  const { geocode, requests } = await fixture(t, [
    { body: photon, delay: 5500 }, { body: nominatim },
  ]);
  const result = await geocode("Test City");
  assert.equal(result?.displayName, "Fallback City");
  assert.equal(result.sw_lat, "17.5000000");
  assert.equal(requests.length, 2);
  assert.equal(requests[0].options.signal.aborted, true);
  checkRequests(requests);
});

test("a stalled Nominatim body times out after Photon returns no results", { timeout: 10000 }, async t => {
  const { geocode, requests } = await fixture(t, [
    { body: { features: [] } }, { body: nominatim, delay: 5500 },
  ]);
  assert.equal(await geocode("Test City"), null);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].options.signal.aborted, true);
  checkRequests(requests);
});

test("a successful Photon response keeps its bounds and skips Nominatim", async t => {
  const { geocode, requests } = await fixture(t, [{ body: photon }]);
  const result = await geocode("Test City");
  assert.equal(result?.displayName, "Photon City");
  assert.equal(result.ne_lat, "20.5000000");
  assert.equal(result.sw_lng, "9.5000000");
  assert.equal(requests.length, 1);
  checkRequests(requests);
});

test("invalid Photon JSON still falls back to Nominatim", async t => {
  const { geocode, requests } = await fixture(t, [{ raw: "{" }, { body: nominatim }]);
  assert.equal((await geocode("Test City"))?.displayName, "Fallback City");
  assert.equal(requests.length, 2);
});

test("unsuccessful providers return no coordinates", async t => {
  const { geocode, requests } = await fixture(t, [
    { status: 503, body: {} }, { status: 503, body: {} },
  ]);
  assert.equal(await geocode("Test City"), null);
  assert.equal(requests.length, 2);
});

test("invalid Nominatim JSON returns no coordinates", async t => {
  const { geocode } = await fixture(t, [{ body: { features: [] } }, { raw: "{" }]);
  assert.equal(await geocode("Test City"), null);
});
