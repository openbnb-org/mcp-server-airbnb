import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// Every value the caller, the geocoder or the page supplies is made up and easy
// to find again.
const STAY = {
  checkin: "2031-03-17",
  checkout: "2031-03-29",
  adults: 135791,
  children: 246802,
  infants: 357913,
  pets: 468024,
  note: "CanaryNote", // Not a tool argument.
};
const TOOLS = {
  airbnb_search: {
    args: { ...STAY, location: "CanaryTown, CanaryLand", minPrice: 579135, maxPrice: 680246, cursor: "CanaryCursor" },
    urlKey: "searchUrl",
    parseFailure: "Failed to parse search results",
  },
  airbnb_listing_details: {
    args: { ...STAY, id: "808182838485" },
    urlKey: "listingUrl",
    parseFailure: "Failed to parse listing details",
  },
};
// None of these may reach stderr. The numbers with a decimal point are the
// geocoder's coordinates, and the last pattern is the path of a request URL.
const TRIP_DETAILS = /canary|2031-03|135791|246802|357913|468024|579135|680246|808182838485|\b(8[34]|171)\.\d|\/(s|rooms)\//i;

// Runs in the server process before dist/index.js and answers every fetch
// itself, so nothing reaches the network.
const preload = ({ robots, geocoder, page }) => `
  const data = { niobeClientData: [["", { data: { presentation: {
    staysSearch: { results: { searchResults: [], paginationInfo: {} } },
    stayProductDetailPage: { sections: { sections: [] } },
  } } }]] };
  const pages = {
    ok: '<script id="data-deferred-state-0">' + JSON.stringify(data) + "</script>",
    unreadable: '<script id="data-deferred-state-0">CanaryPage</script>',
    handoff: '<form method="POST" action="https://www.airbnb.co.in/v2/domain_switch/handoff"></form>',
  };
  const geocoder = ${JSON.stringify(geocoder)};
  globalThis.fetch = async (input) => {
    const { hostname, pathname } = new URL(input);
    if (pathname === "/robots.txt") return new Response(${JSON.stringify(robots)});
    const isPhoton = hostname === "photon.komoot.io";
    if (isPhoton || hostname === "nominatim.openstreetmap.org") {
      if (geocoder === "unreadable") return new Response("CanaryBody");
      if (isPhoton) {
        const properties = { type: "city", name: "CanaryName", country: "CanaryCountry", extent: [171.4, 83.9, 171.6, 83.7] };
        return Response.json({ features: geocoder === "photon" ? [{ properties }] : [] });
      }
      const match = { boundingbox: ["83.7", "83.9", "171.4", "171.6"], display_name: "CanaryName, CanaryCountry" };
      return Response.json(geocoder === "nominatim" ? [match] : []);
    }
    return new Response(pages[${JSON.stringify(page)}]);
  };
`;

// Makes one call on a new server, checks what every call must and must not log,
// and returns the result with all of stderr.
async function call(tool, { robots = "Allow: /", geocoder = "photon", page = "ok", env = {} } = {}) {
  const script = preload({ robots: `User-agent: *\n${robots}`, geocoder, page });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      "--import",
      `data:text/javascript,${encodeURIComponent(script)}`,
      fileURLToPath(new URL("../dist/index.js", import.meta.url)),
    ],
    env,
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr.on("data", (chunk) => { stderr += chunk; });
  // Log lines travel on a different pipe from the tool result, so only the end
  // of stderr shows that every line is in.
  const stderrEnded = new Promise((done) => transport.stderr.once("end", done));
  const client = new Client({ name: "log-privacy-test", version: "0.0.0" });
  let result;
  try {
    await client.connect(transport);
    result = await client.callTool({ name: tool, arguments: TOOLS[tool].args });
  } finally {
    await client.close();
  }
  await stderrEnded;

  assert.doesNotMatch(stderr, TRIP_DETAILS);
  assert.match(stderr, new RegExp(`Tool call received: \\{\\s*"tool": "${tool}"\\s*\\}`));
  assert.match(stderr, new RegExp(
    `Tool call completed: \\{\\s*"tool": "${tool}",\\s*"duration": "\\d+ms",\\s*"success": ${!result.isError}\\s*\\}`
  ));
  return { isError: result.isError, body: JSON.parse(result.content[0].text), stderr };
}

for (const [tool, { urlKey, parseFailure }] of Object.entries(TOOLS)) {
  test(`${tool} logs a successful call without trip details`, async () => {
    const { isError, body } = await call(tool);
    assert.equal(isError, false);
    assert.match(body[urlKey], /check_?in=2031-03-17/); // The caller still gets the link.
  });

  test(`${tool} logs a robots.txt denial without trip details`, async () => {
    const { isError, body, stderr } = await call(tool, { robots: "Disallow: /s/\nDisallow: /rooms/" });
    assert.equal(isError, true);
    assert.match(body.url, /check_?in=2031-03-17/);
    assert.match(stderr, /Path disallowed by robots\.txt/);
    assert.match(stderr, /blocked by robots\.txt/);
  });

  test(`${tool} logs a handoff away from a pinned domain without trip details`, async () => {
    const env = { AIRBNB_BASE_URL: "https://www.airbnb.co.uk" };
    const { isError, body, stderr } = await call(tool, { page: "handoff", env });
    assert.equal(isError, true);
    assert.ok(body.error.includes(`instead of serving ${body[urlKey]}.`), body.error);
    assert.match(stderr, /handed this request off to www\.airbnb\.co\.in instead of serving the requested page\./);
    assert.match(stderr, /Set AIRBNB_BASE_URL=https:\/\/www\.airbnb\.co\.in/);
  });

  test(`${tool} logs a failed domain switch without trip details`, async () => {
    const { isError, body, stderr } = await call(tool, { page: "handoff" });
    assert.equal(isError, true);
    assert.ok(body.error.includes(`instead of serving ${body[urlKey]},`), body.error);
    assert.match(stderr, /switching domain and retrying/);
    assert.match(stderr, /instead of serving the requested page, and retrying on https:\/\/www\.airbnb\.co\.in/);
  });

  test(`${tool} logs an unreadable page without quoting it`, async () => {
    const { isError, body, stderr } = await call(tool, { page: "unreadable" });
    assert.equal(isError, true);
    assert.match(body.details, /CanaryPage/); // The tool result is unchanged.
    assert.match(stderr, new RegExp(`${parseFailure}: \\{\\s*"error": "SyntaxError",`));
    assert.match(stderr, /"origin": "https:\/\/www\.airbnb\.com"/);
  });
}

for (const [geocoder, record] of [
  ["nominatim", /Nominatim fallback succeeded/],
  ["none", /No bounding box from either geocoder/],
  ["unreadable", /Photon geocoding failed: \{\s*"error": "SyntaxError"\s*\}/],
]) {
  test(`airbnb_search logs the "${geocoder}" geocoder outcome without trip details`, async () => {
    const { isError, stderr } = await call("airbnb_search", { geocoder });
    assert.equal(isError, false);
    assert.match(stderr, record);
  });
}
