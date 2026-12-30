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

  // Stay dates that are not a real day written as YYYY-MM-DD, each with the
  // argument its error has to name.
  const badDates = [
    [{ checkin: "2027-02-29" }, "checkin"], // 2027 is not a leap year.
    [{ checkout: "2100-02-29" }, "checkout"], // Nor is 2100.
    [{ checkin: "2027-02-30" }, "checkin"],
    [{ checkin: "2027-04-31" }, "checkin"],
    [{ checkin: "2027-13-01" }, "checkin"],
    [{ checkin: "2027-00-10" }, "checkin"],
    [{ checkout: "2027-03-00" }, "checkout"],
    [{ checkin: "2027-3-1" }, "checkin"],
    [{ checkin: "03/10/2027" }, "checkin"],
    [{ checkin: "20270310" }, "checkin"],
    [{ checkin: " 2027-03-10 " }, "checkin"],
    [{ checkin: "2027-03-10T12:00:00Z" }, "checkin"],
    [{ checkin: "next friday" }, "checkin"],
    [{ checkin: 20270310 }, "checkin"],
    [{ checkin: 0 }, "checkin"],
    [{ checkout: false }, "checkout"],
    [{ checkin: ["2027-03-10"] }, "checkin"],
    [{ checkin: "2027-03-10", checkout: "2027-02-30" }, "checkout"],
  ];
  // Stays that end before they start. The second one ends on a later day of a later month.
  const reversedDates = [
    { checkin: "2027-03-10", checkout: "2027-03-09" },
    { checkin: "2028-01-01", checkout: "2027-12-31" },
  ];
  // Dates that are still sent as given, with the check-in and check-out the page request carries.
  const keptDates = [
    [{}, undefined, undefined],
    [{ checkin: "2027-03-10", checkout: "2027-03-12" }, "2027-03-10", "2027-03-12"],
    [{ checkin: "2028-02-29", checkout: "2028-03-01" }, "2028-02-29", "2028-03-01"],
    [{ checkin: "2000-02-29" }, "2000-02-29", undefined], // One date, a leap day, in the past.
    [{ checkout: "2027-12-31" }, undefined, "2027-12-31"],
    [{ checkin: "2027-12-31", checkout: "2028-01-01" }, "2027-12-31", "2028-01-01"],
    [{ checkin: "2027-03-10", checkout: "2027-03-10" }, "2027-03-10", "2027-03-10"],
    [{ checkin: null, checkout: "" }, undefined, undefined],
  ];
  // Each tool with its required arguments, its page up to the dates, and its two URL keys.
  const dateTools = [
    ["airbnb_search", { location: "Paris", placeId: "abc" }, "https://www.airbnb.com/s/Paris/homes?place_id=abc&", "checkin", "checkout"],
    ["airbnb_listing_details", { id: "12345678" }, "https://www.airbnb.com/rooms/12345678?", "check_in", "check_out"],
  ];

  for (const [tool, required, page, checkinKey, checkoutKey] of dateTools) {
    for (const [dates, argument] of badDates) {
      test(`${tool} rejects the stay dates ${JSON.stringify(dates)} without a request`, async () => {
        const { isError, body, requests } = await call(tool, { ...required, ...dates });
        assert.deepEqual(requests, []);
        assert.equal(isError, true);
        assert.match(body.error, new RegExp(`^${tool} requires "${argument}" as a real date in YYYY-MM-DD format`));
      });
    }

    for (const dates of reversedDates) {
      test(`${tool} rejects the reversed stay ${JSON.stringify(dates)} without a request`, async () => {
        const { isError, body, requests } = await call(tool, { ...required, ...dates });
        assert.deepEqual(requests, []);
        assert.equal(isError, true);
        assert.equal(body.error, `${tool} requires "checkout" on the same day as "checkin" or later`);
      });
    }

    for (const [dates, checkin, checkout] of keptDates) {
      test(`${tool} still sends the stay dates ${JSON.stringify(dates)}`, async () => {
        const { isError, requests } = await call(tool, { ...required, ...dates });
        assert.equal(isError, false);
        const sent = [checkin && `${checkinKey}=${checkin}`, checkout && `${checkoutKey}=${checkout}`, GUESTS];
        assert.deepEqual(requests, [ROBOTS, page + sent.filter(Boolean).join("&")]);
      });
    }
  }

  for (const [tool, argument, args] of [
    ["airbnb_search", "location", { checkin: "2027-02-30" }],
    ["airbnb_listing_details", "id", { id: "", checkin: "2027-03-10", checkout: "2027-03-09" }],
  ]) {
    test(`${tool} reports a missing ${argument} before a bad stay date`, async () => {
      const { isError, body, requests } = await call(tool, args);
      assert.deepEqual(requests, []);
      assert.equal(isError, true);
      assert.match(body.error, new RegExp(`^${tool} requires "${argument}"`));
    });
  }

  test("an unknown tool with a bad stay date is still a protocol error", async () => {
    const { thrown } = await call("airbnb_unknown", { checkin: "2027-02-30" });
    assert.equal(thrown?.code, -32601);
    assert.match(thrown.message, /Unknown tool: airbnb_unknown/);
  });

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
