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

describe("tool arguments", () => {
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

  // Guest counts that used to be truncated, misread or sent as "NaN", each with
  // the argument its error has to name.
  const badGuests = [
    [{ adults: 2.5 }, "adults"],
    [{ adults: 2, children: -1 }, "children"],
    [{ adults: 2, infants: true }, "infants"],
    [{ adults: 2, pets: "yes" }, "pets"],
    [{ adults: "two", children: 2 }, "adults"],
    [{ adults: "2abc" }, "adults"],
    [{ adults: "2.5" }, "adults"],
    [{ adults: "0x10" }, "adults"],
    [{ adults: "" }, "adults"],
    [{ adults: null }, "adults"],
    [{ adults: [3] }, "adults"],
    [{ adults: 1e21 }, "adults"],
    [{ pets: "9007199254740993" }, "pets"], // Too large for a JavaScript number to hold exactly.
  ];
  // Guest counts that keep their query string. No adults and no children sends none.
  const keptGuests = [
    [{}, GUESTS],
    [{ adults: 2, children: 1, infants: 1, pets: 1 }, "adults=2&children=1&infants=1&pets=1"],
    [{ adults: "2", children: "1", infants: "1", pets: "1" }, "adults=2&children=1&infants=1&pets=1"],
    [{ adults: " 2 ", pets: "03" }, "adults=2&children=0&infants=0&pets=3"],
    [{ adults: 0, children: 1 }, "adults=0&children=1&infants=0&pets=0"],
    [{ adults: 0, children: 0, infants: 0, pets: 0 }, ""],
    [{ adults: 0, pets: 2 }, ""],
  ];
  const guestTools = [
    ["airbnb_search", { location: "Paris", placeId: "abc" }, "https://www.airbnb.com/s/Paris/homes?place_id=abc"],
    ["airbnb_listing_details", { id: "12345678" }, "https://www.airbnb.com/rooms/12345678"],
  ];

  for (const [tool, required, page] of guestTools) {
    for (const [guests, argument] of badGuests) {
      test(`${tool} rejects the guest count ${JSON.stringify(guests)} without a request`, async () => {
        const { isError, body, requests } = await call(tool, { ...required, ...guests });
        assert.deepEqual(requests, []);
        assert.equal(isError, true);
        assert.match(body.error, new RegExp(`^${tool} requires "${argument}" as a whole number`));
      });
    }

    for (const [guests, query] of keptGuests) {
      test(`${tool} still sends ${query || "no guest counts"} for ${JSON.stringify(guests)}`, async () => {
        const { isError, requests } = await call(tool, { ...required, ...guests });
        assert.equal(isError, false);
        const separator = page.includes("?") ? "&" : "?";
        assert.deepEqual(requests, [ROBOTS, query ? page + separator + query : page]);
      });
    }
  }

  for (const [tool, argument, args] of [
    ["airbnb_search", "location", { adults: -1 }],
    ["airbnb_listing_details", "id", { id: "", pets: 1.5 }],
  ]) {
    test(`${tool} reports a missing ${argument} before a bad guest count`, async () => {
      const { isError, body, requests } = await call(tool, args);
      assert.deepEqual(requests, []);
      assert.equal(isError, true);
      assert.match(body.error, new RegExp(`^${tool} requires "${argument}"`));
    });
  }

  test("an unknown tool is still a protocol error", async () => {
    const { thrown } = await call("airbnb_unknown", {});
    assert.equal(thrown?.code, -32601);
    assert.match(thrown.message, /Unknown tool: airbnb_unknown/);
  });

  test("an unknown tool with a bad guest count is still a protocol error", async () => {
    const { thrown } = await call("airbnb_unknown", { adults: -1 });
    assert.equal(thrown?.code, -32601);
    assert.match(thrown.message, /Unknown tool: airbnb_unknown/);
  });
});
