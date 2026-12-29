import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// Runs in the server process before dist/index.js, so nothing reaches the network.
// Every domain except airbnb.co.in answers with a handoff to airbnb.co.in.
const preload = `
  globalThis.fetch = async (input) => {
    const { origin, pathname } = new URL(input);
    console.error("FETCH " + origin + pathname);
    if (pathname === "/robots.txt") return new Response("User-agent: *\\nAllow: /");
    if (origin === "https://www.airbnb.co.in") return new Response("<html></html>");
    return new Response('<form method="POST" action="https://www.airbnb.co.in/v2/domain_switch/handoff"></form>');
  };
`;

// Calls both tools and returns their text plus the pages the server requested.
async function run(baseUrl) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      "--import",
      `data:text/javascript,${encodeURIComponent(preload)}`,
      fileURLToPath(new URL("../dist/index.js", import.meta.url)),
    ],
    env: { AIRBNB_BASE_URL: baseUrl, DISABLE_GEOCODING: "true" },
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr.on("data", (chunk) => { stderr += chunk; });
  // FETCH lines travel on a different pipe from the tool results, so a result can
  // arrive first. Only the end of stderr shows that every line is in.
  const stderrEnded = new Promise((done) => transport.stderr.once("end", done));
  const client = new Client({ name: "base-url-pin-test", version: "0.0.0" });
  const texts = [];
  try {
    await client.connect(transport);
    for (const [name, args] of [["airbnb_search", { location: "Paris" }], ["airbnb_listing_details", { id: "1" }]]) {
      const result = await client.callTool({ name, arguments: args });
      texts.push(result.content[0].text);
    }
  } finally {
    await client.close();
  }
  await stderrEnded;
  const pages = [...stderr.matchAll(/^FETCH (\S+)$/gm)].map((m) => m[1]).filter((url) => !url.endsWith("/robots.txt"));
  return { texts, pages };
}

for (const pinned of ["https://www.airbnb.co.uk", "https://www.airbnb.com"]) {
  test(`AIRBNB_BASE_URL=${pinned} is kept when Airbnb hands off elsewhere`, async () => {
    const { texts, pages } = await run(pinned);
    assert.deepEqual(pages, [`${pinned}/s/Paris/homes`, `${pinned}/rooms/1`]);
    for (const text of texts) {
      assert.match(text, /handed this request off to www\.airbnb\.co\.in/);
      assert.match(text, /Set AIRBNB_BASE_URL=https:\/\/www\.airbnb\.co\.in/);
    }
  });
}

test("a blank AIRBNB_BASE_URL still follows the handoff and remembers it", async () => {
  const { pages } = await run("");
  assert.deepEqual(pages, [
    "https://www.airbnb.com/s/Paris/homes",
    "https://www.airbnb.co.in/s/Paris/homes",
    "https://www.airbnb.co.in/rooms/1",
  ]);
});
