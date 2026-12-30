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

  // propertyType values outside the four supported ones. The search used to drop
  // most of them and report success, and it sent the three inherited names as the filter.
  const badPropertyTypes = [
    "apartment",
    "hotel",
    "Entire_Home",
    " private_room ",
    "1",
    "constructor",
    "toString",
    "__proto__",
    0,
    1,
    false,
    true,
    [],
    ["entire_home"],
    {},
    { toString: "x" },
  ];
  // The supported values with the ID each one sends, and the three ways to ask for no filter.
  const keptPropertyTypes = [
    [{ propertyType: "entire_home" }, "1"],
    [{ propertyType: "private_room" }, "2"],
    [{ propertyType: "shared_room" }, "3"],
    [{ propertyType: "hotel_room" }, "4"],
    [{}, undefined],
    [{ propertyType: null }, undefined],
    [{ propertyType: "" }, undefined],
  ];
  const paris = { location: "Paris", placeId: "abc" };
  const parisPage = "https://www.airbnb.com/s/Paris/homes?place_id=abc";

  for (const propertyType of badPropertyTypes) {
    test(`airbnb_search rejects the propertyType ${JSON.stringify(propertyType)} without a request`, async () => {
      const { isError, body, requests } = await call("airbnb_search", { ...paris, propertyType });
      assert.deepEqual(requests, []);
      assert.equal(isError, true);
      assert.equal(
        body.error,
        'airbnb_search requires "propertyType" as one of "entire_home", "private_room", "shared_room", "hotel_room", or left out'
      );
    });
  }

  for (const [args, id] of keptPropertyTypes) {
    test(`airbnb_search still sends ${id ? `property type ID ${id}` : "no property type"} for ${JSON.stringify(args)}`, async () => {
      const { isError, requests } = await call("airbnb_search", { ...paris, ...args });
      assert.equal(isError, false);
      const filter = id ? `&l2_property_type_ids%5B%5D=${id}` : "";
      assert.deepEqual(requests, [ROBOTS, `${parisPage}&${GUESTS}${filter}`]);
    });
  }

  test("airbnb_search still sends a propertyType between the prices and the cursor", async () => {
    const { isError, requests } = await call("airbnb_search", {
      ...paris, checkin: "2027-03-10", checkout: "2027-03-14", minPrice: 50, maxPrice: 200, cursor: "abc", propertyType: "private_room",
    });
    assert.equal(isError, false);
    assert.deepEqual(requests, [
      ROBOTS,
      `${parisPage}&checkin=2027-03-10&checkout=2027-03-14&${GUESTS}` +
        "&price_min=50&price_max=200&l2_property_type_ids%5B%5D=2&cursor=abc",
    ]);
  });

  test("airbnb_search reports a missing location before an unsupported propertyType", async () => {
    const { isError, body, requests } = await call("airbnb_search", { propertyType: "apartment" });
    assert.deepEqual(requests, []);
    assert.equal(isError, true);
    assert.match(body.error, /^airbnb_search requires "location"/);
  });

  test("airbnb_search still ignores the unknown argument property_type", async () => {
    const { isError, requests } = await call("airbnb_search", { ...paris, property_type: "apartment" });
    assert.equal(isError, false);
    assert.deepEqual(requests, [ROBOTS, `${parisPage}&${GUESTS}`]);
  });

  test("airbnb_listing_details still ignores a propertyType", async () => {
    const { isError, requests } = await call("airbnb_listing_details", { id: "12345678", propertyType: "apartment" });
    assert.equal(isError, false);
    assert.deepEqual(requests, [ROBOTS, `https://www.airbnb.com/rooms/12345678?${GUESTS}`]);
  });

  test("an unknown tool with an unsupported propertyType is still a protocol error", async () => {
    const { thrown } = await call("airbnb_unknown", { propertyType: "apartment" });
    assert.equal(thrown?.code, -32601);
    assert.match(thrown.message, /Unknown tool: airbnb_unknown/);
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
