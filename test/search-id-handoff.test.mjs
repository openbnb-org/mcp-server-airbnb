import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const encoded = (value) => Buffer.from(value).toString("base64");
const cards = ["StayListing:42", "DemandStayListing:43", "Corrupt:44", "StayListing:45\n"].map((id) => ({
  demandStayListing: { id: encoded(id) },
  structuredContent: { primaryLine: [{ body: "2 bedrooms" }] },
  structuredDisplayPrice: {
    explanationData: { priceDetails: [{ items: [{
      __typename: "HighlightExplanationLineItem",
      description: "Total", priceString: "$100",
    }] }] },
  },
}));
const data = { niobeClientData: [["StaysSearch", {
  data: { presentation: { staysSearch: { results: { searchResults: cards, paginationInfo: {} } } } },
}]] };
const html = `<script id="data-deferred-state-0">${JSON.stringify(data)}</script>`;

async function run(baseUrl) {
  // The stub admits only these search URLs and never falls through to the network.
  const preload = `globalThis.fetch = async (input) => {
    const { origin, pathname } = new URL(String(input));
    if (!["https://www.airbnb.com", "https://www.airbnb.co.in", "https://www.airbnb.co.uk"].includes(origin) || pathname !== "/s/Paris/homes") {
      throw new Error("Unexpected fixture request: " + String(input));
    }
    console.error("FETCH " + origin + pathname);
    if (origin === "https://www.airbnb.com") {
      return new Response('<form method="POST" action="https://www.airbnb.co.in/v2/domain_switch/handoff"></form>');
    }
    return new Response(${JSON.stringify(html)});
  };`;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", `data:text/javascript,${encodeURIComponent(preload)}`, fileURLToPath(new URL("../dist/index.js", import.meta.url))],
    env: { AIRBNB_BASE_URL: baseUrl, DISABLE_GEOCODING: "true", IGNORE_ROBOTS_TXT: "true" },
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr.on("data", (chunk) => { stderr += chunk; });
  const client = new Client({ name: "search-id-handoff-test", version: "1" });
  try {
    await client.connect(transport);
    const payloads = [];
    for (const compact of [false, true]) {
      const result = await client.callTool({ name: "airbnb_search", arguments: { location: "Paris", compact } });
      assert.equal(result.isError, false);
      payloads.push(JSON.parse(result.content[0].text));
    }
    return { payloads, pages: [...stderr.matchAll(/^FETCH (\S+)$/gm)].map((match) => match[1]) };
  } finally {
    await client.close();
  }
}

function assertPayloads(payloads, origin) {
  for (const payload of payloads) {
    const searchUrl = new URL(payload.searchUrl);
    assert.equal(searchUrl.origin, origin);
    assert.equal(searchUrl.pathname, "/s/Paris/homes");
    assert.equal(payload.searchResults.length, 4);
    for (const [index, id] of [[0, "42"], [1, "43"]]) {
      assert.equal(payload.searchResults[index].id, id);
      assert.equal(payload.searchResults[index].url, `${origin}/rooms/${id}`);
    }
    for (const card of payload.searchResults.slice(2)) {
      assert.ok(!("id" in card));
      assert.ok(!("url" in card));
    }
    for (const card of payload.searchResults) {
      assert.deepEqual(card.priceBreakdown, { lineItems: [{ description: "Total", price: "$100", type: "total" }] });
    }
  }
}

test("search follows a handoff and keeps its origin for the next request", { timeout: 10000 }, async () => {
  const { payloads, pages } = await run("");
  assert.deepEqual(pages, [
    "https://www.airbnb.com/s/Paris/homes",
    "https://www.airbnb.co.in/s/Paris/homes",
    "https://www.airbnb.co.in/s/Paris/homes",
  ]);
  assertPayloads(payloads, "https://www.airbnb.co.in");
});

test("search uses the explicitly configured origin in both modes", { timeout: 10000 }, async () => {
  const { payloads, pages } = await run("https://www.airbnb.co.uk");
  assert.deepEqual(pages, ["https://www.airbnb.co.uk/s/Paris/homes", "https://www.airbnb.co.uk/s/Paris/homes"]);
  assertPayloads(payloads, "https://www.airbnb.co.uk");
});
