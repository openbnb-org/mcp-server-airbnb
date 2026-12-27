import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// Runs in the server process before dist/index.js and answers every fetch, so
// nothing reaches the network. robots.txt fails at startup and on the first tool
// call, then loads and blocks listing pages.
const preload = `
  let robotsRequests = 0;
  globalThis.fetch = async (url) => {
    if (new URL(url).pathname === "/robots.txt") {
      robotsRequests += 1;
      if (robotsRequests === 1) throw new Error("network down");
      if (robotsRequests === 2) return new Response("", { status: 503 });
      if (robotsRequests === 3) return new Response("User-agent: *\\nDisallow: /rooms/");
      throw new Error("robots.txt was requested again after it loaded");
    }
    const page = { niobeClientData: [["", { data: { presentation: {
      stayProductDetailPage: { sections: { sections: [] } },
    } } }]] };
    return new Response('<script id="data-deferred-state-0">' + JSON.stringify(page) + "</script>");
  };
`;

test("a failed robots.txt fetch is retried on the next call, and a loaded one is kept", async () => {
  const { AIRBNB_BASE_URL, IGNORE_ROBOTS_TXT, ...env } = process.env;
  const client = new Client({ name: "robots-retry-test", version: "0.0.0" });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [
      "--import", `data:text/javascript,${encodeURIComponent(preload)}`,
      fileURLToPath(new URL("../dist/index.js", import.meta.url)),
    ],
    env,
    stderr: "ignore",
  }));
  try {
    const call = () => client.callTool({ name: "airbnb_listing_details", arguments: { id: "12345678" } });

    const whileUnavailable = await call();
    assert.equal(whileUnavailable.isError, false, "allowed while robots.txt is unavailable");

    for (const attempt of ["once robots.txt loads", "from the stored rules"]) {
      const { isError, content } = await call();
      assert.equal(isError, true, `blocked ${attempt}`);
      assert.match(JSON.parse(content[0].text).error, /disallowed by Airbnb's robots\.txt/);
    }
  } finally {
    await client.close();
  }
});
