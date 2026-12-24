import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import {
  compactSearchResult,
  decodeListingId,
} from "../dist/util.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixtures = JSON.parse(
  readFileSync(join(__dirname, "fixtures", "search-results.json"), "utf8")
).map(({ _comment, ...result }) => result);
const [typical, noBadges, malformed] = fixtures;
const BASE = "https://www.airbnb.com";

test("compactSearchResult decodes the listing id and derives the url", () => {
  const out = compactSearchResult(typical, BASE);
  assert.equal(out.id, "1700894224964602838");
  assert.equal(out.url, "https://www.airbnb.com/rooms/1700894224964602838");
});

test("compactSearchResult lifts the nested listing name to the top level", () => {
  const out = compactSearchResult(typical, BASE);
  assert.equal(out.name, "NEW! Mt. Hood Escape | Pool, Bunk Room & Dogs Okay");
});

test("compactSearchResult keeps coordinates as numbers", () => {
  const out = compactSearchResult(typical, BASE);
  assert.equal(out.latitude, 45.3651);
  assert.equal(out.longitude, -121.9887);
});

test("compactSearchResult preserves the bedroom/bed/bath line verbatim", () => {
  // This line is the only structured capacity information Airbnb exposes on a
  // search card, so it must survive compaction unaltered.
  assert.equal(compactSearchResult(typical, BASE).layout, "4 bedrooms, 5 beds, 2 baths");
  assert.equal(compactSearchResult(noBadges, BASE).layout, "4 bedrooms, 6 beds, 2.5 baths");
});

test("compactSearchResult strips the trailing separator from priceDetails", () => {
  const out = compactSearchResult(typical, BASE);
  assert.equal(out.priceDetails, "3 nights x $376.55: $1,129.65");
});

test("compactSearchResult keeps the full price label, including any discount", () => {
  assert.equal(
    compactSearchResult(typical, BASE).price,
    "$1,130 for 3 nights, originally $1,368"
  );
  assert.equal(compactSearchResult(noBadges, BASE).price, "$1,012 for 3 nights");
});

test("compactSearchResult omits absent and empty fields rather than emitting null", () => {
  const out = compactSearchResult(noBadges, BASE);
  assert.ok(!("badges" in out), "empty badges should be dropped");
  assert.ok(!("latitude" in out), "missing coordinate should be dropped");
  assert.ok(!("longitude" in out), "missing coordinate should be dropped");
  // The keys that do carry information must survive.
  assert.equal(out.name, "Hilltop Home w/ Hot Tub");
  assert.equal(out.rating, "4.95 out of 5 average rating, 191 reviews");
});

test("compactSearchResult drops the constant 'Price details' title", () => {
  const out = compactSearchResult(typical, BASE);
  assert.ok(!JSON.stringify(out).includes("Price details"));
});

test("compactSearchResult drops the redundant base64 listing id", () => {
  const out = compactSearchResult(typical, BASE);
  assert.ok(!JSON.stringify(out).includes("RGVtYW5kU3RheUxpc3Rpbmc"));
});

test("compactSearchResult survives a malformed result without throwing", () => {
  const out = compactSearchResult(malformed, BASE);
  assert.equal(out.layout, "2 bedrooms, 2 beds, 1 bath");
  assert.ok(!("id" in out), "an undecodable id should be omitted, not guessed");
  assert.ok(!("url" in out), "no url without an id");
});

test("compactSearchResult returns non-objects unchanged", () => {
  assert.equal(compactSearchResult(null, BASE), null);
  assert.equal(compactSearchResult("x", BASE), "x");
});

test("compaction saves bytes STRUCTURALLY, not just by dropping indentation", () => {
  // Measured like-for-like: unindented against unindented, so formatting cannot
  // inflate the result. Fixture annotations are excluded from both modes.
  const verbose = fixtures.map((r) => {
    const id = decodeListingId(r.demandStayListing?.id);
    return id ? { id, url: `${BASE}/rooms/${id}`, ...r } : { ...r };
  });

  const verboseFlat = Buffer.byteLength(JSON.stringify(verbose), "utf8");
  const compactFlat = Buffer.byteLength(
    JSON.stringify(fixtures.map((r) => compactSearchResult(r, BASE))),
    "utf8"
  );

  const structural = 1 - compactFlat / verboseFlat;
  assert.ok(
    structural > 0.5,
    `structural reduction should exceed 50%, got ${(structural * 100).toFixed(1)}% ` +
      `(${verboseFlat} -> ${compactFlat} bytes, both unindented)`
  );
});

test("dropping indentation is a real but secondary saving", () => {
  const verbose = fixtures.map((r) => ({ ...r }));
  const pretty = Buffer.byteLength(JSON.stringify(verbose, null, 2), "utf8");
  const flat = Buffer.byteLength(JSON.stringify(verbose), "utf8");
  const formatting = 1 - flat / pretty;
  // Asserted as a band: large enough to be worth doing, small enough that nobody
  // mistakes it for where the win comes from.
  assert.ok(formatting > 0.1 && formatting < 0.4, `formatting saving was ${(formatting * 100).toFixed(1)}%`);
});

test("end-to-end compaction combines both effects", () => {
  // Compare the default pretty response with the opt-in compact response.
  // Both use the same decoded-ID guard and omit fixture annotations.
  const verbose = fixtures.map((r) => {
    const id = decodeListingId(r.demandStayListing?.id);
    return id ? { id, url: `${BASE}/rooms/${id}`, ...r } : { ...r };
  });

  const before = Buffer.byteLength(JSON.stringify(verbose, null, 2), "utf8");
  const after = Buffer.byteLength(
    JSON.stringify(fixtures.map((r) => compactSearchResult(r, BASE))),
    "utf8"
  );

  const saved = 1 - after / before;
  assert.ok(
    saved > 0.5,
    `expected >50% reduction, got ${(saved * 100).toFixed(1)}% (${before} -> ${after} bytes)`
  );
});


// --- BLOCKER: base64 decoding must not fabricate a listing id ---

test("compactSearchResult rejects a corrupt id that decodes to a colon-bearing string", () => {
  // Buffer.from(x, "base64") does NOT throw on invalid input - it silently skips
  // invalid characters and decodes the rest. The hyphen here is ignored, so this
  // garbage decodes cleanly to "Corrupt:12345" and a naive split(":")[1] yields the
  // plausible-looking id "12345" for a listing that does not exist.
  const corrupt = { demandStayListing: { id: "Q29ycnVwdDox-MjM0NQ==" } };
  const out = compactSearchResult(corrupt, BASE);
  assert.ok(!("id" in out), "a corrupt id must be omitted, never guessed");
  assert.ok(!("url" in out), "no url may be built from a fabricated id");
});

test("compactSearchResult accepts a genuine DemandStayListing id", () => {
  const real = { demandStayListing: { id: "RGVtYW5kU3RheUxpc3Rpbmc6NTM2MTA3MTU=" } };
  const out = compactSearchResult(real, BASE);
  assert.equal(out.id, "53610715");
  assert.equal(out.url, "https://www.airbnb.com/rooms/53610715");
});

test("compactSearchResult rejects a decoded value with the wrong prefix", () => {
  // Base64 of "SomethingElse:53610715" - valid base64, wrong entity.
  const wrong = { demandStayListing: { id: Buffer.from("SomethingElse:53610715").toString("base64") } };
  assert.ok(!("id" in compactSearchResult(wrong, BASE)));
});

test("compactSearchResult rejects a non-numeric listing id", () => {
  const wrong = { demandStayListing: { id: Buffer.from("DemandStayListing:abc").toString("base64") } };
  assert.ok(!("id" in compactSearchResult(wrong, BASE)));
});

test("a result with an unusable id still returns everything else it has", () => {
  // Partial output beats all-or-nothing: the layout and price are still worth having
  // even when the id cannot be trusted.
  const out = compactSearchResult(
    {
      demandStayListing: { id: "!!!not-base64!!!", description: { name: { localizedStringWithTranslationPreference: "A Cabin" } } },
      structuredContent: { primaryLine: "4 bedrooms, 5 beds, 3 baths" },
    },
    BASE
  );
  assert.equal(out.name, "A Cabin");
  assert.equal(out.layout, "4 bedrooms, 5 beds, 3 baths");
  assert.ok(!("id" in out));
});

test("search keeps the default response and opts into compact JSON offline", { timeout: 10000 }, async (t) => {
  // Supply the pre-flattening shape consumed by the actual tool handler.
  const raw = fixtures.map((result) => ({
    ...result,
    badges: result.badges ? [{ text: result.badges }] : [],
    structuredContent: {
      primaryLine: [{ body: result.structuredContent.primaryLine }],
    },
  }));
  const paginationInfo = { nextPageCursor: "fixture-next-page" };
  const data = { niobeClientData: [["StaysSearch", {
    data: { presentation: { staysSearch: { results: { searchResults: raw, paginationInfo } } } },
  }]] };
  const html = `<script id="data-deferred-state-0">${JSON.stringify(data)}</script>`;
  const preload = `globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.origin !== "https://www.airbnb.com" || !url.pathname.startsWith("/s/")) {
      throw new Error("Unexpected fixture request: " + url);
    }
    return new Response(${JSON.stringify(html)}, { status: 200 });
  };`;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", `data:text/javascript,${encodeURIComponent(preload)}`, join(__dirname, "../dist/index.js")],
    env: { IGNORE_ROBOTS_TXT: "true", DISABLE_GEOCODING: "true" },
    stderr: "pipe",
  });
  transport.stderr.resume();
  const client = new Client({ name: "compact-fixture-test", version: "1" });
  t.after(() => client.close());
  await client.connect(transport);

  const call = async (options) => {
    const response = await client.callTool({
      name: "airbnb_search",
      arguments: { location: "Fixture", ...options },
    });
    assert.equal(response.isError, false);
    return response.content[0].text;
  };
  const normal = await call({});
  assert.equal(await call({ compact: false }), normal);
  const payload = JSON.parse(normal);
  assert.equal(normal, JSON.stringify(payload, null, 2));
  assert.deepEqual(payload.paginationInfo, paginationInfo);
  assert.equal(payload.searchResults.length, raw.length);
  const [first, , malformedResult] = payload.searchResults;
  assert.equal(first.id, "1700894224964602838");
  assert.equal(first.url, `${BASE}/rooms/${first.id}`);
  assert.deepEqual(first.demandStayListing, typical.demandStayListing);
  assert.ok(!("id" in malformedResult));
  assert.ok(!("url" in malformedResult));
  assert.equal(malformedResult.structuredContent.primaryLine, malformed.structuredContent.primaryLine);

  const compactText = await call({ compact: true });
  const compactPayload = JSON.parse(compactText);
  assert.equal(compactText, JSON.stringify(compactPayload));
  assert.equal(compactPayload.searchUrl, payload.searchUrl);
  assert.deepEqual(compactPayload.paginationInfo, paginationInfo);
  assert.deepEqual(compactPayload.searchResults, payload.searchResults.map((result) => compactSearchResult(result, BASE)));
});
