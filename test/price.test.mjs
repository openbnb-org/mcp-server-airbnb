import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { compactSearchResult, extractPriceBreakdown, cleanObject, flattenArraysInObject } from "../dist/util.js";
const BASE = "https://www.airbnb.com";
const typical = JSON.parse(readFileSync(new URL("./fixtures/search-results.json", import.meta.url)))[0];
const prices = JSON.parse(
  readFileSync(new URL("./fixtures/price-details.json", import.meta.url), "utf8")
);

test("extractPriceBreakdown flattens line groups into ordered line items", () => {
  const out = extractPriceBreakdown(prices.discounted);
  assert.deepEqual(out.lineItems, [
    { description: "3 nights x $890.67", price: "$2,672.00" },
    { description: "Special offer", price: "-$52.50", type: "discount" },
    { description: "Price after discount", price: "$2,522.00", type: "total" },
  ]);
});

test("extractPriceBreakdown labels discount and total items by their __typename", () => {
  const items = extractPriceBreakdown(prices.discounted).lineItems;
  assert.equal(items.find((i) => i.description === "Special offer").type, "discount");
  assert.equal(items.find((i) => i.description === "Price after discount").type, "total");
  // A plain subtotal is untyped rather than mislabelled.
  assert.ok(!("type" in items[0]));
});

test("extractPriceBreakdown surfaces the before-taxes caveat when Airbnb states it", () => {
  assert.equal(extractPriceBreakdown(prices.discounted).note, "$2,522.00 total before taxes");
});

test("extractPriceBreakdown omits the note when Airbnb does not state it", () => {
  // The label lives only on highlight items, so most listings have no tax statement.
  // Absent must mean absent — never a default that implies taxes are included.
  const out = extractPriceBreakdown(prices.plain);
  assert.ok(!("note" in out), "no note should be invented when the payload has none");
  assert.deepEqual(out.lineItems, [
    { description: "3 nights x $1,083.83", price: "$3,251.49" },
  ]);
});

test("extractPriceBreakdown returns null when there is no price explanation", () => {
  assert.equal(extractPriceBreakdown(prices.empty), null);
  assert.equal(extractPriceBreakdown({}), null);
  assert.equal(extractPriceBreakdown(null), null);
});

test("extractPriceBreakdown keeps the sign of a discount", () => {
  // "-$52.50" flattened into a joined string loses nothing textually, but a caller
  // summing line items needs the sign to survive as part of the value.
  const items = extractPriceBreakdown(prices.discounted).lineItems;
  assert.ok(items.some((i) => i.price.startsWith("-")));
});

test("compactSearchResult prefers a structured breakdown over the flattened string", () => {
  const breakdown = extractPriceBreakdown(prices.discounted);
  const out = compactSearchResult(typical, BASE, breakdown);
  assert.deepEqual(out.priceBreakdown, breakdown);
  assert.ok(!("priceDetails" in out), "the lossy string should not be emitted alongside");
});

test("compactSearchResult keeps the flattened string when no breakdown is supplied", () => {
  const out = compactSearchResult(typical, BASE);
  assert.equal(out.priceDetails, "3 nights x $376.55: $1,129.65");
  assert.ok(!("priceBreakdown" in out));
});

test("structured priceBreakdown shape is destroyed if passed through flattenArraysInObject", () => {
  // Documented composition rule on 0.3.0: extractPriceBreakdown MUST run before
  // cleanObject, and the result must be attached AFTER flattenArraysInObject.
  // flattenArraysInObject joins arrays-of-objects into a string, so the structured
  // lineItems array does not survive a direct flatten — which is why the search path
  // never flattens the breakdown itself.
  const breakdown = extractPriceBreakdown(prices.discounted);
  assert.ok(Array.isArray(breakdown.lineItems));
  assert.equal(typeof breakdown.lineItems[0], "object");
  const flattened = flattenArraysInObject(breakdown);
  assert.equal(typeof flattened.lineItems, "string");
  assert.ok(flattened.lineItems.includes("Special offer"));
});

test("attaching priceBreakdown after flatten preserves the structured shape", () => {
  // Mirrors the airbnb_search path: flatten the card, then set priceBreakdown.
  const card = flattenArraysInObject({
    structuredDisplayPrice: {
      primaryLine: { accessibilityLabel: "$1,130 for 3 nights" },
      explanationData: { priceDetails: "3 nights x $376.55: $1,129.65" },
    },
  });
  const breakdown = extractPriceBreakdown(prices.discounted);
  const out = { ...card, priceBreakdown: breakdown };
  assert.deepEqual(out.priceBreakdown.lineItems, breakdown.lineItems);
  assert.equal(out.priceBreakdown.note, "$2,522.00 total before taxes");
  assert.ok(Array.isArray(out.priceBreakdown.lineItems));
});

test("malformed groups and items are omitted without inventing values", () => {
  const raw = { structuredDisplayPrice: { explanationData: { priceDetails: [
    null, "bad", {}, { items: "bad" }, { items: [null, 12, {},
      { description: {}, priceString: [] },
      { description: "Known description", priceString: 15 },
      { priceString: "-$10", __typename: "__proto__" },
      { description: "Unknown type", __typename: "OtherLineItem" },
      { description: "Malformed type", __typename: { toString: null } },
    ] },
  ] } } };
  assert.deepEqual(extractPriceBreakdown(raw), { lineItems: [
    { description: "Known description" }, { price: "-$10" }, { description: "Unknown type" }, { description: "Malformed type" },
  ] });
  for (const groups of [null, {}, "bad", [], [null, { items: null }]]) {
    assert.equal(extractPriceBreakdown({ structuredDisplayPrice: { explanationData: { priceDetails: groups } } }), null);
  }
});

test("missing typenames retain untyped prices and no inferred tax status", () => {
  const raw = structuredClone(prices.discounted);
  cleanObject(raw);
  const out = extractPriceBreakdown(raw);
  assert.equal(out.lineItems.length, 3);
  assert.ok(out.lineItems.every((item) => !("type" in item)));
  const plain = structuredClone(prices.plain);
  plain.structuredDisplayPrice.explanationData.priceDetails[0].items[0].accessibilityLabel = "Total";
  assert.ok(!("note" in extractPriceBreakdown(plain)));
});

test("search attaches typed breakdowns after flattening in default and compact modes", { timeout: 10000 }, async (t) => {
  const raw = [prices.discounted, prices.plain, prices.empty,
    { structuredDisplayPrice: { explanationData: { priceDetails: [null, { items: "bad" }] } } },
  ].map((price, index) => ({
    demandStayListing: { id: Buffer.from(`DemandStayListing:${index + 1}`).toString("base64") },
    ...structuredClone(price),
  }));
  const paginationInfo = { nextPageCursor: "price-fixture-next" };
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
    args: ["--import", `data:text/javascript,${encodeURIComponent(preload)}`, new URL("../dist/index.js", import.meta.url).pathname],
    env: { IGNORE_ROBOTS_TXT: "true", DISABLE_GEOCODING: "true" },
    stderr: "pipe",
  });
  transport.stderr.resume();
  const client = new Client({ name: "price-fixture-test", version: "1" });
  t.after(() => client.close());
  await client.connect(transport);
  const call = async (options) => {
    const response = await client.callTool({ name: "airbnb_search", arguments: { location: "Fixture", ...options } });
    assert.equal(response.isError, false);
    return response.content[0].text;
  };
  const normal = await call({});
  assert.equal(await call({ compact: false }), normal);
  const defaultPayload = JSON.parse(normal);
  assert.equal(normal, JSON.stringify(defaultPayload, null, 2));
  const compactText = await call({ compact: true });
  const compactPayload = JSON.parse(compactText);
  assert.equal(compactText, JSON.stringify(compactPayload));
  for (const payload of [defaultPayload, compactPayload]) {
    assert.deepEqual(payload.paginationInfo, paginationInfo);
    assert.equal(payload.searchResults.length, 4);
    assert.deepEqual(payload.searchResults[0].priceBreakdown, extractPriceBreakdown(prices.discounted));
    assert.deepEqual(payload.searchResults[1].priceBreakdown, extractPriceBreakdown(prices.plain));
    assert.ok(!("note" in payload.searchResults[1].priceBreakdown));
    assert.ok(!("priceBreakdown" in payload.searchResults[2]));
    assert.ok(!("priceBreakdown" in payload.searchResults[3]));
    assert.equal(payload.searchResults[0].priceBreakdown.lineItems[1].type, "discount");
    assert.equal(payload.searchResults[0].priceBreakdown.lineItems[2].type, "total");
  }
  assert.equal(typeof defaultPayload.searchResults[0].structuredDisplayPrice.explanationData.priceDetails, "string");
  assert.ok(!("priceDetails" in compactPayload.searchResults[0]));
  assert.equal(defaultPayload.searchUrl, compactPayload.searchUrl);
});
