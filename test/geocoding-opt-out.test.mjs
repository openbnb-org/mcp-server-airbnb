import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import MCPTester from "../test-extension.js";

const locations = ["Paris, France", "Copenhagen, Denmark", "Munich, Bavaria, Germany"];
const bounds = ["ne_lat", "ne_lng", "sw_lat", "sw_lng"];
const searchUrl = location => `https://www.airbnb.com/s/${location.replace(/,\s*/g, "--").replace(/\s+/g, "-")}/homes`;
const reply = body => ({ result: { content: [{ type: "text", text: JSON.stringify(body) }] } });

// Run the built server in a separate process so each startup reads its own setting.
// Every fetch is intercepted; there is no delegation to the real network.
const bootstrap = `
  globalThis.fetch = async input => {
    const url = new URL(input instanceof Request ? input.url : input);
    console.error('TEST_FETCH ' + JSON.stringify(url.href));
    if (url.hostname === 'photon.komoot.io') {
      return Response.json({ features: process.env.TEST_FALLBACK === 'true' ? [] : [
        { properties: { type: 'city', name: 'Paris', extent: [2.2, 48.9, 2.4, 48.8] } }
      ] });
    }
    if (url.hostname === 'nominatim.openstreetmap.org') {
      return Response.json([{ boundingbox: ['48.8', '48.9', '2.2', '2.4'], display_name: 'Paris' }]);
    }
    if (url.origin === 'https://www.airbnb.com' && url.pathname.startsWith('/s/')) {
      const data = { niobeClientData: [[null, { data: { presentation: { staysSearch: {
        results: { searchResults: [], paginationInfo: {} }
      } } } }]] };
      return new Response('<script id="data-deferred-state-0">' + JSON.stringify(data) + '</script>');
    }
    throw new Error('Unexpected offline request: ' + url.href);
  };
  await import(process.argv[1]);
`;

for (const mode of ["disabled", "enabled", "fallback"]) {
  test(`built server: ${mode} geocoding`, { timeout: 10000 }, async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--input-type=module", "-e", bootstrap, fileURLToPath(new URL("../dist/index.js", import.meta.url))],
      env: { ...process.env, IGNORE_ROBOTS_TXT: "true", DISABLE_GEOCODING: mode === "disabled" ? "true" : "false", TEST_FALLBACK: String(mode === "fallback") },
      stderr: "pipe",
    });
    const client = new Client({ name: "geocoding-opt-out-test", version: "1" });
    let stderr = "";
    try {
      await client.connect(transport);
      transport.stderr.on("data", chunk => { stderr += chunk.toString(); });
      const requests = [];
      for (const location of mode === "disabled" ? locations : [locations[0]]) {
        const result = await client.callTool({ name: "airbnb_search", arguments: { location } });
        assert.equal(result.isError, false);
        const body = JSON.parse(result.content[0].text);
        assert.deepEqual(body.searchResults, []);
        assert.equal(body.error, undefined);
        const url = new URL(body.searchUrl);
        assert.equal(url.origin + url.pathname, searchUrl(location));
        for (const key of bounds) assert.equal(url.searchParams.has(key), mode !== "disabled");
        requests.push(url.href);
      }
      await client.close();
      const fetched = stderr.split("\n").filter(line => line.startsWith("TEST_FETCH ")).map(line => new URL(JSON.parse(line.slice(11))));
      assert.deepEqual(fetched.filter(url => url.hostname === "www.airbnb.com").map(url => url.href), requests);
      const geocoders = fetched.filter(url => url.hostname !== "www.airbnb.com").map(url => url.hostname);
      assert.deepEqual(geocoders, mode === "disabled" ? [] : mode === "enabled" ? ["photon.komoot.io"] : ["photon.komoot.io", "nominatim.openstreetmap.org"]);
    } finally {
      await client.close();
    }
  });
}

test("live geocoding assertion accepts only valid opt-out searches", async t => {
  const previous = process.env.DISABLE_GEOCODING;
  process.env.DISABLE_GEOCODING = "true";
  t.after(() => {
    if (previous === undefined) delete process.env.DISABLE_GEOCODING;
    else process.env.DISABLE_GEOCODING = previous;
  });
  const cases = [
    ["valid search", location => reply({ searchUrl: searchUrl(location), searchResults: [] }), true],
    ["missing result", () => ({}), false],
    ["malformed JSON", () => ({ result: { content: [{ text: "{" }] } }), false],
    ["missing URL", () => reply({ searchResults: [] }), false],
    ["relative URL", () => reply({ searchUrl: "/s/Paris/homes", searchResults: [] }), false],
    ["wrong host", () => reply({ searchUrl: "https://example.com/s/Paris--France/homes", searchResults: [] }), false],
    ["wrong location", () => reply({ searchUrl: searchUrl("Other"), searchResults: [] }), false],
    ["wrong content type", location => { const out = reply({ searchUrl: searchUrl(location), searchResults: [] }); out.result.content[0].type = "image"; return out; }, false],
    ["empty error", location => reply({ searchUrl: searchUrl(location), searchResults: [], error: "" }), false],
    ["malformed results", location => reply({ searchUrl: searchUrl(location), searchResults: {} }), false],
    ["missing results", location => reply({ searchUrl: searchUrl(location) }), false],
    ["payload error", location => reply({ searchUrl: searchUrl(location), searchResults: [], error: "failure" }), false],
    ["tool error", location => { const out = reply({ searchUrl: searchUrl(location), searchResults: [] }); out.result.isError = true; return out; }, false],
    ["JSON-RPC error", () => ({ error: { message: "failure" } }), false],
    ...bounds.map(key => [`unexpected ${key}`, location => reply({ searchUrl: searchUrl(location) + `?${key}=`, searchResults: [] }), false]),
  ];
  for (const [label, response, expected] of cases) {
    await t.test(label, async () => {
      const tester = new MCPTester();
      let calls = 0;
      tester.sendRequest = async (method, params) => {
        assert.equal(method, "tools/call");
        assert.equal(params.name, "airbnb_search");
        calls++;
        return response(params.arguments.location);
      };
      assert.equal(await tester.testGeocoding(), expected);
      assert.equal(calls, locations.length);
    });
  }
});

for (const setting of [undefined, "false", "TRUE"]) {
  test(`live geocoding assertion keeps enabled checks for ${setting}`, async t => {
    const previous = process.env.DISABLE_GEOCODING;
    if (setting === undefined) delete process.env.DISABLE_GEOCODING;
    else process.env.DISABLE_GEOCODING = setting;
    t.after(() => {
      if (previous === undefined) delete process.env.DISABLE_GEOCODING;
      else process.env.DISABLE_GEOCODING = previous;
    });
    const tester = new MCPTester();
    tester.sendRequest = async (method, params) => reply({ searchUrl: searchUrl(params.arguments.location), searchResults: [] });
    assert.equal(await tester.testGeocoding(), false);
    const centers = [[48.85, 2.35], [55.65, 12.55], [48.2, 11.55]];
    tester.sendRequest = async (method, params) => {
      const [lat, lng] = centers[locations.indexOf(params.arguments.location)];
      const url = new URL(searchUrl(params.arguments.location));
      for (const [key, value] of [["ne_lat", lat + 0.05], ["sw_lat", lat - 0.05], ["ne_lng", lng + 0.05], ["sw_lng", lng - 0.05]]) url.searchParams.set(key, value);
      return reply({ searchUrl: url.href, searchResults: [] });
    };
    assert.equal(await tester.testGeocoding(), true);
    tester.sendRequest = async () => reply({ searchUrl: searchUrl("Other") + "?ne_lat=1&sw_lat=0&ne_lng=1&sw_lng=0", searchResults: [] });
    assert.equal(await tester.testGeocoding(), false);
  });
}
