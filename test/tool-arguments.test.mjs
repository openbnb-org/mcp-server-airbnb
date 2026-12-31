import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// The niobeClientData of the listing pages that the stub serves for these ids. Each
// page has an amenities section titled "Offers" and one highlight of its own. Every
// pdpPresentation carries a different highlight, which must never replace that one.
const sections = (amenities) => ["", { data: { presentation: { stayProductDetailPage: { sections: { sections: [
  { sectionId: "AMENITIES_DEFAULT", section: { title: "Offers", ...amenities } },
  { sectionId: "HIGHLIGHTS_DEFAULT", section: { highlights: [{ title: "Self check-in" }] } },
] } } } } }];
const groups = (group, ...items) =>
  ({ seeAllAmenitiesGroups: [{ title: group, amenities: items.map((title) => ({ title })) }] });
const pdp = (amenities, id) =>
  ["", { data: { node: { id, pdpPresentation: { amenities, highlights: [{ title: "Pool" }] } } } }];
const none = { seeAllAmenitiesGroups: [] };
const kitchen = pdp(groups("Kitchen", "Oven"));
const bathroom = pdp(groups("Bathroom", "Hair dryer"));
const LISTING_PAGES = {
  "no-groups": [sections(none), kitchen],
  "groups-without-amenities": [sections(groups("Bathroom")), kitchen],
  "own-groups": [sections(groups("Bathroom", "Hair dryer")), kitchen],
  "no-pdp": [sections(none)],
  "pdp-without-amenities": [sections(none), pdp(none)],
  "two-pdps": [sections(none), kitchen, bathroom],
  "no-group-list-and-two-pdps": [sections({}), kitchen, bathroom],
  "111": [sections(none), pdp(groups("Kitchen", "Oven"), btoa("DemandStayListing:111"))],
  "222": [sections(none), pdp(groups("Kitchen", "Oven"), btoa("DemandStayListing:999"))],
  "333": [sections(none), pdp(groups("Kitchen", "Oven"), "%%%")],
  "conflicting-title": [sections(none), pdp({ title: "What this place offers", ...groups("Kitchen", "Oven") })],
  "untitled-section": [
    sections({ ...none, title: undefined }),
    pdp({ title: "What this place offers", ...groups("Kitchen", "Oven") }),
  ],
};

const ROBOTS = "https://www.airbnb.com/robots.txt";
const GUESTS = "adults=1&children=0&infants=0&pets=0";

// Runs in the server process before dist/index.js. It answers every fetch
// itself and writes the URL to a file first, so nothing reaches the network.
// robots.txt always fails, which makes the server ask for it again on each call.
const preload = (requestLog) => `
  import { appendFileSync } from "node:fs";
  const listingPages = ${JSON.stringify(LISTING_PAGES)};
  const page = { niobeClientData: [["", { data: { presentation: {
    staysSearch: { results: { searchResults: [], paginationInfo: {} } },
    stayProductDetailPage: { sections: { sections: [] } },
  } } }]] };
  globalThis.fetch = async (url) => {
    appendFileSync(${JSON.stringify(requestLog)}, url + "\\n");
    const { hostname, pathname } = new URL(url);
    if (pathname === "/robots.txt") return new Response("", { status: 503 });
    const listingPage = listingPages[pathname.split("/")[2]];
    if (listingPage) {
      return new Response('<script id="data-deferred-state-0">' + JSON.stringify({ niobeClientData: listingPage }) + "</script>");
    }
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

  // Checks what airbnb_listing_details returns for a listing page above. The title
  // and the highlight always come from the section tree; only the amenities differ.
  async function assertAmenities(id, seeAllAmenitiesGroups) {
    const { isError, body } = await call("airbnb_listing_details", { id });
    assert.equal(isError, false);
    assert.deepEqual(body.details, [
      { id: "AMENITIES_DEFAULT", title: "Offers", seeAllAmenitiesGroups },
      { id: "HIGHLIGHTS_DEFAULT", highlights: "Self check-in" },
    ]);
  }

  for (const id of ["no-groups", "groups-without-amenities"]) {
    test(`airbnb_listing_details fills an amenities section that has no amenities for ${id}`, async () => {
      await assertAmenities(id, { Kitchen: "Oven" });
    });
  }

  test("airbnb_listing_details still keeps the amenities that a section has", async () => {
    await assertAmenities("own-groups", { Bathroom: "Hair dryer" });
  });

  for (const id of ["no-pdp", "pdp-without-amenities", "two-pdps"]) {
    test(`airbnb_listing_details still returns the empty amenities section for ${id}`, async () => {
      await assertAmenities(id, {});
    });
  }

  test("airbnb_listing_details still fills a section without a group list when two entries carry a pdpPresentation", async () => {
    await assertAmenities("no-group-list-and-two-pdps", { Kitchen: "Oven" });
  });

  test("airbnb_listing_details fills an empty amenities section from an entry that names the listing", async () => {
    await assertAmenities("111", { Kitchen: "Oven" });
  });

  test("airbnb_listing_details leaves an empty amenities section when the only entry names another listing", async () => {
    await assertAmenities("222", {});
  });

  test("airbnb_listing_details leaves an empty amenities section when the only entry has a malformed id", async () => {
    await assertAmenities("333", {});
  });

  test("airbnb_listing_details keeps the title of an empty amenities section that it fills", async () => {
    await assertAmenities("conflicting-title", { Kitchen: "Oven" });
  });

  test("airbnb_listing_details adds no title to an empty amenities section that it fills", async () => {
    const { isError, body } = await call("airbnb_listing_details", { id: "untitled-section" });
    assert.equal(isError, false);
    assert.deepEqual(body.details[0], { id: "AMENITIES_DEFAULT", seeAllAmenitiesGroups: { Kitchen: "Oven" } });
  });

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
