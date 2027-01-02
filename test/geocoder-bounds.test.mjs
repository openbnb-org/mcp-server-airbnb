import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = mkdtempSync(join(tmpdir(), "airbnb-geocoder-bounds-"));
const requestLog = join(dir, "requests.txt");
const repliesFile = join(dir, "replies.json");
const PHOTON = "photon.komoot.io";
const NOMINATIM = "nominatim.openstreetmap.org";

// Runs in the server process before dist/index.js. It answers every fetch itself
// and writes the URL to a file first, so nothing reaches the network. A geocoder
// reply is raw JSON text from a file that each test writes before its call, so a
// value such as 1e999 reaches the server's own parser.
const preload = `
  import { appendFileSync, readFileSync } from "node:fs";
  const listing = { demandStayListing: { id: btoa("DemandStayListing:123"),
    location: { coordinate: { latitude: 39.8, longitude: -89.6 } } } };
  const page = { niobeClientData: [["", { data: { presentation: { staysSearch: {
    results: { searchResults: [listing], paginationInfo: {} } } } } }]] };
  globalThis.fetch = async (url) => {
    appendFileSync(${JSON.stringify(requestLog)}, url + "\\n");
    const { hostname, pathname } = new URL(url);
    if (pathname === "/robots.txt") return new Response("User-agent: *\\nAllow: /\\n");
    if (hostname === "www.airbnb.com") {
      return new Response('<script id="data-deferred-state-0">' + JSON.stringify(page) + "</script>");
    }
    const raw = JSON.parse(readFileSync(${JSON.stringify(repliesFile)}, "utf8"))[hostname];
    if (typeof raw !== "string") throw new Error("unexpected host " + hostname);
    return new Response(raw, { headers: { "content-type": "application/json" } });
  };
`;

// Photon's extent is [west, north, east, south]. Nominatim's boundingbox is [south, north, west, east].
const photon = (extent) => `{"features":[{"properties":{"name":"Testville","type":"city","extent":${extent}}}]}`;
const nominatim = (box) => `[{"display_name":"Fallback Town, Example","boundingbox":${box}}]`;
const NO_PHOTON = `{"features":[]}`;
// A usable Nominatim box that differs from every Photon box here, so its use shows in the search URL.
const FALLBACK = nominatim(`["37.08","37.28","-93.42","-93.18"]`);

// Expected boxes are [ne_lat, ne_lng, sw_lat, sw_lng] as the search URL has them,
// after the server's padding of 25% with a minimum of 0.1 degrees.
const TESTVILLE = ["39.9700000", "-89.4700000", "39.5500000", "-89.8700000"];
const FALLBACK_TOWN = ["37.3800000", "-93.0800000", "36.9800000", "-93.5200000"];

// Each of these has four entries, so it used to count as a box.
const unusablePhoton = {
  "words": `["west","north","east","south"]`,
  "numbers sent as text": `["-89.77","39.87","-89.57","39.65"]`,
  "null for south": `[-89.77,39.87,-89.57,null]`,
  "1e999 for north": `[-89.77,1e999,-89.57,39.65]`,
  "four letters instead of a list": `"abcd"`,
  "a latitude of 139.87": `[-89.77,139.87,-89.57,39.65]`,
  "a longitude of -189.77": `[-189.77,39.87,-89.57,39.65]`,
  "south above north": `[-89.77,39.65,-89.57,39.87]`,
};
const unusableNominatim = {
  "a word for south": `["south","39.87","-89.77","-89.57"]`,
  "null entries": `[null,null,null,null]`,
  "empty text for south": `["","39.87","-89.77","-89.57"]`,
  "the text Infinity for north": `["39.65","Infinity","-89.77","-89.57"]`,
  "comma decimals": `["39,65","39,87","-89,77","-89,57"]`,
  "text after each number": `["39.65abc","39.87 N","-89.77deg","-89.57x"]`,
  "a latitude of 139.87": `["39.65","139.87","-89.77","-89.57"]`,
  "south above north": `["39.87","39.65","-89.77","-89.57"]`,
};

// Replies that were handled correctly before: [name, replies, geocoders asked, box].
const controls = [
  ["a Photon box", { photon: photon(`[-89.77,39.87,-89.57,39.65]`) }, [PHOTON], TESTVILLE],
  ["a Photon box with edges at 0", { photon: photon(`[0,0.4,0.6,0]`) }, [PHOTON],
    ["0.5000000", "0.7500000", "-0.1000000", "-0.1500000"]],
  ["a Photon point at 0, 0", { photon: photon(`[0,0,0,0]`) }, [PHOTON],
    ["0.1000000", "0.1000000", "-0.1000000", "-0.1000000"]],
  ["a Photon box with negative values", { photon: photon(`[-70.8,-33.3,-70.5,-33.6]`) }, [PHOTON],
    ["-33.2000000", "-70.4000000", "-33.7000000", "-70.9000000"]],
  ["a Photon box at the limits of both ranges", { photon: photon(`[-180,90,180,-90]`) }, [PHOTON],
    ["90.0000000", "180.0000000", "-90.0000000", "-180.0000000"]],
  // Not judged here: such a box can cross the 180 degree meridian.
  ["a Photon box with west greater than east", { photon: photon(`[179.5,-16,-179.5,-17]`) }, [PHOTON],
    ["-15.7500000", "-179.4000000", "-17.2500000", "179.4000000"]],
  ["Nominatim's box after a Photon box with three entries", { photon: photon(`[-89.77,39.87,-89.57]`) },
    [PHOTON, NOMINATIM], FALLBACK_TOWN],
  ["a Nominatim box of text with zero and negative values",
    { photon: NO_PHOTON, nominatim: nominatim(`["-0.3","0","-0.5","0"]`) }, [PHOTON, NOMINATIM],
    ["0.1000000", "0.1250000", "-0.4000000", "-0.6250000"]],
  ["a Nominatim box of numbers", { photon: NO_PHOTON, nominatim: nominatim(`[39.65,39.87,-89.77,-89.57]`) },
    [PHOTON, NOMINATIM], TESTVILLE],
  ["no box after a Nominatim box with three entries",
    { photon: NO_PHOTON, nominatim: nominatim(`["39.65","39.87","-89.77"]`) }, [PHOTON, NOMINATIM], null],
];

const clients = {};

// Starts one server for each DISABLE_GEOCODING value and keeps it for later calls.
async function server(optOut) {
  if (clients[optOut]) return clients[optOut];
  writeFileSync(requestLog, "");
  const client = new Client({ name: "geocoder-bounds-test", version: "0.0.0" });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [
      "--import", `data:text/javascript,${encodeURIComponent(preload)}`,
      fileURLToPath(new URL("../dist/index.js", import.meta.url)),
    ],
    env: { DISABLE_GEOCODING: optOut },
    stderr: "ignore",
  }));
  // The startup request shows that the server really uses the stub.
  assert.equal(readFileSync(requestLog, "utf8"), "https://www.airbnb.com/robots.txt\n");
  return (clients[optOut] = client);
}

// Makes one search and checks which geocoders it asked and which box it sent to Airbnb.
// A box of null means that the search URL has none of the four parameters.
async function expectSearch({ photon, nominatim = FALLBACK, placeId, optOut = "false" }, geocoders, box) {
  const client = await server(optOut);
  writeFileSync(requestLog, "");
  writeFileSync(repliesFile, JSON.stringify({ [PHOTON]: photon, [NOMINATIM]: nominatim }));
  const result = await client.callTool({ name: "airbnb_search", arguments: { location: "Testville", placeId } });
  const body = JSON.parse(result.content[0].text);
  const requests = readFileSync(requestLog, "utf8").split("\n").filter(Boolean);
  const url = new URL(body.searchUrl);
  const sent = ["ne_lat", "ne_lng", "sw_lat", "sw_lng"].map((key) => url.searchParams.get(key));

  assert.deepEqual(requests.slice(0, -1).map((request) => new URL(request).hostname), geocoders);
  assert.deepEqual(sent, box ?? [null, null, null, null]);
  // The search page is requested with exactly this URL, and the search still returns its listing.
  assert.equal(requests.at(-1), body.searchUrl);
  assert.equal(result.isError, false);
  assert.equal(body.searchResults.length, 1);
  return url;
}

describe("geocoder bounds in airbnb_search", { concurrency: false }, () => {
  after(async () => {
    for (const client of Object.values(clients)) await client.close();
    rmSync(dir, { recursive: true, force: true });
  });

  for (const [name, extent] of Object.entries(unusablePhoton)) {
    test(`a Photon box with ${name} gives way to Nominatim's box`, async () => {
      await expectSearch({ photon: photon(extent) }, [PHOTON, NOMINATIM], FALLBACK_TOWN);
    });
  }

  for (const [name, box] of Object.entries(unusableNominatim)) {
    test(`a Nominatim box with ${name} gives a search without a box`, async () => {
      await expectSearch({ photon: NO_PHOTON, nominatim: nominatim(box) }, [PHOTON, NOMINATIM], null);
    });
  }

  for (const [name, replies, geocoders, box] of controls) {
    test(`airbnb_search still uses ${name}`, async () => {
      await expectSearch(replies, geocoders, box);
    });
  }

  // Unusable boxes are on offer in both cases, and neither geocoder is asked.
  const unusable = { photon: photon(unusablePhoton["words"]), nominatim: nominatim(unusableNominatim["null entries"]) };

  test("airbnb_search still asks no geocoder when placeId is given", async () => {
    const url = await expectSearch({ ...unusable, placeId: "ChIJexample" }, [], null);
    assert.equal(url.searchParams.get("place_id"), "ChIJexample");
  });

  test("airbnb_search still asks no geocoder when DISABLE_GEOCODING is true", async () => {
    const url = await expectSearch({ ...unusable, optOut: "true" }, [], null);
    assert.equal(url.searchParams.get("place_id"), null);
  });
});
