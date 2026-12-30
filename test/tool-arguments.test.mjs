import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const ROBOTS = "https://www.airbnb.com/robots.txt";
const GUESTS = "adults=1&children=0&infants=0&pets=0";

// The niobeClientData of the search pages that the stub serves for these locations.
const listing = (id) => ({ demandStayListing: { id: btoa(`StayListing:${id}`) } });
const search = (searchResults, nextPageCursor) =>
  ["", { data: { presentation: { staysSearch: { results: { searchResults, paginationInfo: { nextPageCursor } } } } } }];
const other = ["", { data: {} }];
const SEARCH_PAGES = {
  "later-entry": [other, search([listing(42)], "after-42")],
  "empty-first-entry": [search([], "after-none"), search([listing(42)], "after-42")],
  "two-later-entries": [other, search([listing(42)], "after-42"), search([listing(43)], "after-43")],
  "no-search-entry": [other, other],
  "later-entry-without-a-list": [other, ["", { data: { presentation: { staysSearch: { results: {} } } } }]],
};

// Runs in the server process before dist/index.js. It answers every fetch
// itself and writes the URL to a file first, so nothing reaches the network.
// robots.txt always fails, which makes the server ask for it again on each call.
const preload = (requestLog) => `
  import { appendFileSync } from "node:fs";
  const page = { niobeClientData: [["", { data: { presentation: {
    staysSearch: { results: { searchResults: [], paginationInfo: {} } },
    stayProductDetailPage: { sections: { sections: [] } },
  } } }]] };
  const searchPages = ${JSON.stringify(SEARCH_PAGES)};
  globalThis.fetch = async (url) => {
    appendFileSync(${JSON.stringify(requestLog)}, url + "\\n");
    const { hostname, pathname } = new URL(url);
    if (pathname === "/robots.txt") return new Response("", { status: 503 });
    if (hostname === "photon.komoot.io") {
      return Response.json({ features: [{ properties: { type: "city", extent: [2, 49, 3, 48] } }] });
    }
    const niobeClientData = searchPages[pathname.split("/")[2]];
    return new Response('<script id="data-deferred-state-0">' + JSON.stringify(niobeClientData ? { niobeClientData } : page) + "</script>");
  };
`;

describe("required tool arguments", () => {
  const dir = mkdtempSync(join(tmpdir(), "airbnb-tool-arguments-"));
  const requestLog = join(dir, "requests.txt");
  const client = new Client({ name: "tool-arguments-test", version: "0.0.0" });

  // Makes one call and returns its result with the requests it caused.
  async function call(name, args) {
    writeFileSync(requestLog, "");
    const outcome = await client.callTool({ name, arguments: args }).then(
      (result) => ({ isError: result.isError, body: JSON.parse(result.content[0].text) }),
      (error) => ({ thrown: error })
    );
    return { ...outcome, requests: readFileSync(requestLog, "utf8").split("\n").filter(Boolean) };
  }

  before(async () => {
    writeFileSync(requestLog, "");
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [
        "--import", `data:text/javascript,${encodeURIComponent(preload(requestLog))}`,
        fileURLToPath(new URL("../dist/index.js", import.meta.url)),
      ],
      stderr: "ignore",
    }));
    // The startup request shows that the server really uses the stub.
    assert.equal(readFileSync(requestLog, "utf8"), `${ROBOTS}\n`);
  });

  after(async () => {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // The search results normally sit in the first entry of niobeClientData.
  test("airbnb_search reads the results from a later entry when it is the only search", async () => {
    const { isError, body } = await call("airbnb_search", { location: "later-entry", placeId: "abc" });
    assert.equal(isError, false);
    assert.deepEqual(body.searchResults.map(({ id }) => id), ["42"]);
    assert.deepEqual(body.paginationInfo, { nextPageCursor: "after-42" });
  });

  test("airbnb_search still returns an empty first entry when a later one has results", async () => {
    const { isError, body } = await call("airbnb_search", { location: "empty-first-entry", placeId: "abc" });
    assert.equal(isError, false);
    assert.deepEqual(body.searchResults, []);
    assert.deepEqual(body.paginationInfo, { nextPageCursor: "after-none" });
  });

  for (const location of ["two-later-entries", "no-search-entry", "later-entry-without-a-list"]) {
    test(`airbnb_search still reports the first entry's parse error for ${location}`, async () => {
      const { isError, body } = await call("airbnb_search", { location, placeId: "abc" });
      assert.equal(isError, true);
      assert.equal(body.error, "Failed to parse search results from Airbnb. The page structure may have changed.");
      assert.equal(body.diagnosis, "Key 'presentation' not found. Available keys: []");
    });
  }

  const rejected = {
    airbnb_search: [
      {},
      { location: null },
      { location: "" },
      { location: " \t\n" },
      { location: 94110 },
      { location: ["Paris"] },
      { placeId: "ChIJD7fiBh9u5kcRYJSMaMOCCwQ" },
    ],
    airbnb_listing_details: [
      {},
      { id: null },
      { id: "" },
      { id: " \t\n" },
      { id: true },
      { id: { value: "12345678" } },
      { id: 12345678.5 },
      { id: 2 ** 60 }, // Too large for a JavaScript number to hold exactly.
    ],
  };

  for (const [tool, argument] of [["airbnb_search", "location"], ["airbnb_listing_details", "id"]]) {
    for (const args of rejected[tool]) {
      test(`${tool} rejects ${JSON.stringify(args)} without a request`, async () => {
        const { isError, body, requests } = await call(tool, args);
        assert.deepEqual(requests, []);
        assert.equal(isError, true);
        assert.match(body.error, new RegExp(`^${tool} requires "${argument}"`));
      });
    }
  }

  test("airbnb_search still geocodes and searches a location", async () => {
    const { isError, requests } = await call("airbnb_search", { location: "Paris, France" });
    assert.equal(isError, false);
    assert.deepEqual(requests, [
      ROBOTS,
      "https://photon.komoot.io/api/?q=Paris%2C%20France&limit=5",
      "https://www.airbnb.com/s/Paris--France/homes?ne_lat=49.2500000&ne_lng=3.2500000" +
        `&sw_lat=47.7500000&sw_lng=1.7500000&${GUESTS}`,
    ]);
  });

  test("airbnb_search still skips geocoding when placeId comes with a location", async () => {
    const { isError, requests } = await call("airbnb_search", { location: "Paris", placeId: "abc" });
    assert.equal(isError, false);
    assert.deepEqual(requests, [ROBOTS, `https://www.airbnb.com/s/Paris/homes?place_id=abc&${GUESTS}`]);
  });

  for (const id of ["12345678", "1234567890123456789", 12345678]) {
    test(`airbnb_listing_details still accepts the ${typeof id} id ${id}`, async () => {
      const { isError, requests } = await call("airbnb_listing_details", { id });
      assert.equal(isError, false);
      assert.deepEqual(requests, [ROBOTS, `https://www.airbnb.com/rooms/${id}?${GUESTS}`]);
    });
  }

  test("an unknown tool is still a protocol error", async () => {
    const { thrown } = await call("airbnb_unknown", {});
    assert.equal(thrown?.code, -32601);
    assert.match(thrown.message, /Unknown tool: airbnb_unknown/);
  });
});
