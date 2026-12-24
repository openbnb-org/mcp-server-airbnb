import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

test("offline MCP handlers preserve search cards and listing sections while adding Superhost data", { timeout: 15000 }, async () => {
  const client = new Client({ name: "offline-test", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", fileURLToPath(new URL("./fixtures/offline-fetch.mjs", import.meta.url)),
      fileURLToPath(new URL("../dist/index.js", import.meta.url))],
    env: { DISABLE_GEOCODING: "true" },
    stderr: "pipe",
  });
  transport.stderr?.resume();
  try {
    await client.connect(transport);
    const call = async (name, args) => {
      const result = await client.callTool({ name, arguments: args });
      assert.ok(!result.isError, JSON.stringify(result));
      return JSON.parse(result.content[0].text);
    };
    const search = await call("airbnb_search", { location: "Offline" });
    assert.equal(search.searchResults.length, 3);
    assert.equal(search.searchResults[0].id, "30326310");
    assert.equal(search.searchResults[0].url, "https://www.airbnb.com/rooms/30326310");
    assert.equal(search.searchResults[0].badges, "Guest favorite");
    assert.equal(search.searchResults[0].badgeType, "SUPERHOST");
    assert.equal(search.searchResults[1].badgeType, "TOP_X_GUEST_FAVORITE");
    assert.equal(search.searchResults[2].badges, "Guest favorite");
    assert.ok(!("badgeType" in search.searchResults[2]));
    assert.deepEqual(search.paginationInfo, { nextPageCursor: "offline-next" });

    for (const [id, expected] of [["hostSuperhost", true], ["hostNotSuperhost", false], ["hostMissing", undefined], ["healthy", true]]) {
      const listing = await call("airbnb_listing_details", { id });
      const host = listing.details.find((section) => section.id === "HOST");
      if (expected === undefined) assert.equal(host, undefined);
      else assert.equal(host.isSuperhost, expected);
      assert.deepEqual(listing.details.find((section) => section.id === "LOCATION_DEFAULT"), {
        id: "LOCATION_DEFAULT", lat: 48.41, lng: -114.34, title: "Location",
      });
      if (id === "healthy") {
        assert.ok(listing.details.find((section) => section.id === "AMENITIES_DEFAULT").seeAllAmenitiesGroups);
        assert.match(listing.details.find((section) => section.id === "HIGHLIGHTS_DEFAULT").highlights, /Dive right in/);
      }
    }
  } finally {
    await client.close();
  }
});
