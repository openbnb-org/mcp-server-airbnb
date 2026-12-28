import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// Exercise the real handler over stdio. Every fetch is replaced before startup;
// an unexpected URL throws instead of reaching the network.
test("listing handler recovers coordinates only for the requested listing", { timeout: 15000 }, async () => {
  const pair = { latitude: 45.3535, longitude: -121.9452 };
  const nodeEntry = (id, coordinate) => ["NodeQuery", { data: { node: { id: btoa(`StayListing:${id}`), location: { coordinate } } } }];
  const cases = [
    { id: "101", section: { title: "Where" }, nodes: [nodeEntry("999", { latitude: 1, longitude: 2 }), nodeEntry("101", pair)], expected: { id: "LOCATION_DEFAULT", title: "Where", lat: 45.3535, lng: -121.9452 } },
    { id: "102", section: { lat: 0, lng: 0 }, nodes: [nodeEntry("102", pair)], expected: { id: "LOCATION_DEFAULT", lat: 0, lng: 0 } },
    { id: "103", section: {}, nodes: [nodeEntry("999", pair)], expected: { id: "LOCATION_DEFAULT" } },
    { id: "104", section: { lat: 1 }, nodes: [nodeEntry("104", { latitude: 1 }), nodeEntry("999", pair)], expected: { id: "LOCATION_DEFAULT", lat: 1 } },
    { id: "105", section: null, nodes: [nodeEntry("105", pair)], expected: { id: "LOCATION_DEFAULT", lat: 45.3535, lng: -121.9452 } },
    { id: "106", section: { lat: "bad", lng: 1 }, nodes: [nodeEntry("106", pair)], expected: { id: "LOCATION_DEFAULT", lat: 45.3535, lng: -121.9452 } },
  ];
  const fixtures = Object.fromEntries(cases.map(({ id, section, nodes }) => [id, {
    niobeClientData: [["SectionsQuery", { data: { presentation: { stayProductDetailPage: { sections: { sections: section === null ? [] : [{ sectionId: "LOCATION_DEFAULT", section }] } } } } }], ...nodes],
  }]));
  const preload = `
    const fixtures = ${JSON.stringify(fixtures)};
    globalThis.fetch = async (input) => {
      const url = new URL(String(input));
      if (url.origin !== "https://www.airbnb.com") throw new Error("Unexpected offline URL: " + url);
      if (url.pathname === "/robots.txt") return new Response("");
      const fixture = fixtures[url.pathname.split("/").at(-1)];
      if (!fixture) throw new Error("Unexpected offline listing: " + url);
      return new Response('<script id="data-deferred-state-0" type="application/json">' + JSON.stringify(fixture) + '</script>');
    };
  `;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", `data:text/javascript;base64,${Buffer.from(preload).toString("base64")}`, fileURLToPath(new URL("../dist/index.js", import.meta.url))],
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr.on("data", chunk => { stderr += chunk; });
  const client = new Client({ name: "offline-location-test", version: "1" });
  try {
    await client.connect(transport);
    for (const { id, expected } of cases) {
      const result = await client.callTool({ name: "airbnb_listing_details", arguments: { id } });
      assert.equal(result.isError, false, stderr);
      assert.deepEqual(JSON.parse(result.content[0].text).details, [expected], `listing ${id}`);
    }
  } finally {
    await client.close();
    await transport.close();
  }
});
