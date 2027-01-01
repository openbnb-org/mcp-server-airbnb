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

// Runs in the server process before dist/index.js. It answers every fetch
// itself and writes the URL to a file first, so nothing reaches the network.
// robots.txt always fails, which makes the server ask for it again on each call.
const preload = (requestLog) => `
  import { appendFileSync } from "node:fs";
  const page = { niobeClientData: [["", { data: { presentation: {
    staysSearch: { results: { searchResults: [], paginationInfo: {} } },
    stayProductDetailPage: { sections: { sections: [] } },
  } } }]] };
  globalThis.fetch = async (url) => {
    appendFileSync(${JSON.stringify(requestLog)}, url + "\\n");
    const { hostname, pathname } = new URL(url);
    if (pathname === "/robots.txt") return new Response("", { status: 503 });
    if (hostname === "photon.komoot.io") {
      return Response.json({ features: [{ properties: { type: "city", extent: [2, 49, 3, 48] } }] });
    }
    return new Response('<script id="data-deferred-state-0">' + JSON.stringify(page) + "</script>");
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

// ignoreRobotsText is the one option that both tools take. This server gets the
// same stub, except that robots.txt loads and disallows every path, so the
// requests show whether a call obeyed it.
describe("ignoreRobotsText", () => {
  const dir = mkdtempSync(join(tmpdir(), "airbnb-robots-option-"));
  const requestLog = join(dir, "requests.txt");
  const client = new Client({ name: "robots-option-test", version: "0.0.0" });
  // Runs after the stub above and replaces its answer for robots.txt.
  const disallowAll = `
    const stub = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const response = await stub(url);
      return new URL(url).pathname === "/robots.txt" ? new Response("User-agent: *\\nDisallow: /") : response;
    };
  `;
  const blocked = /disallowed by Airbnb's robots\.txt/;
  const calls = {
    airbnb_search: {
      args: { location: "Paris", placeId: "abc" },
      page: `https://www.airbnb.com/s/Paris/homes?place_id=abc&${GUESTS}`,
    },
    airbnb_listing_details: {
      args: { id: "12345678" },
      page: `https://www.airbnb.com/rooms/12345678?${GUESTS}`,
    },
  };

  // Makes one call and returns its error text with the requests it caused.
  async function call(name, args) {
    writeFileSync(requestLog, "");
    const result = await client.callTool({ name, arguments: args });
    const requests = readFileSync(requestLog, "utf8").split("\n").filter(Boolean);
    return { isError: result.isError, error: JSON.parse(result.content[0].text).error, requests };
  }

  before(async () => {
    writeFileSync(requestLog, "");
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [
        "--import", `data:text/javascript,${encodeURIComponent(preload(requestLog))}`,
        "--import", `data:text/javascript,${encodeURIComponent(disallowAll)}`,
        fileURLToPath(new URL("../dist/index.js", import.meta.url)),
      ],
      stderr: "ignore",
    }));
    // robots.txt loads at startup, so no call asks for it again.
    assert.equal(readFileSync(requestLog, "utf8"), `${ROBOTS}\n`);
  });

  after(async () => {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  });

  for (const [tool, { args, page }] of Object.entries(calls)) {
    for (const value of ["false", "true", "", 0, 1]) {
      test(`${tool} rejects ignoreRobotsText ${JSON.stringify(value)} without a request`, async () => {
        const { isError, error, requests } = await call(tool, { ...args, ignoreRobotsText: value });
        assert.deepEqual(requests, []);
        assert.equal(isError, true);
        assert.match(error, new RegExp(`^${tool} requires "ignoreRobotsText" as the boolean true or false`));
      });
    }

    const unset = [["left out", {}], ["null", { ignoreRobotsText: null }], ["false", { ignoreRobotsText: false }]];
    for (const [label, option] of unset) {
      test(`${tool} still obeys robots.txt when ignoreRobotsText is ${label}`, async () => {
        const { isError, error, requests } = await call(tool, { ...args, ...option });
        assert.deepEqual(requests, []);
        assert.equal(isError, true);
        assert.match(error, blocked);
      });
    }

    test(`${tool} still skips robots.txt when ignoreRobotsText is true`, async () => {
      const { isError, requests } = await call(tool, { ...args, ignoreRobotsText: true });
      assert.equal(isError, false);
      assert.deepEqual(requests, [page]);
    });
  }

  test('airbnb_search rejects ignoreRobotsText "false" before it geocodes the location', async () => {
    const { isError, requests } = await call("airbnb_search", { location: "Paris, France", ignoreRobotsText: "false" });
    assert.deepEqual(requests, []);
    assert.equal(isError, true);
  });
});
