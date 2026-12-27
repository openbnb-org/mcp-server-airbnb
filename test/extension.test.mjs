import test from "node:test";
import assert from "node:assert/strict";
import MCPTester from "../test-extension.js";

function toolResponse(payload, isError = false) {
  return { result: { isError, content: [{ type: "text", text: JSON.stringify(payload) }] } };
}

const searchCases = [
  ["empty search results", toolResponse({ searchResults: [] }), true],
  ["populated search results", toolResponse({ searchResults: [{ id: "123" }] }), true],
  ["MCP error with valid results", toolResponse({ searchResults: [] }, true), false],
  ["MCP parser error", toolResponse({ error: "Failed to parse search results" }, true), false],
  ["payload error", toolResponse({ error: "Search failed" }), false],
  ["payload error alongside results", toolResponse({ error: "Search failed", searchResults: [] }), false],
  ["missing search results", toolResponse({}), false],
  ...[null, {}, "", "results", 0].map((searchResults) => [
    `non-array search results: ${JSON.stringify(searchResults)}`, toolResponse({ searchResults }), false,
  ]),
  ["JSON-RPC error", { error: { code: -32603, message: "Internal error" } }, false],
  ["missing result", {}, false],
  ["missing content", { result: {} }, false],
  ["empty content", { result: { content: [] } }, false],
  ["malformed JSON", { result: { content: [{ text: "not JSON" }] } }, false],
];

for (const [label, response, expected] of searchCases) {
  test(`testSearchTool verdict: ${label}`, async (t) => {
    t.mock.method(console, "log", () => {});
    t.mock.method(console, "error", () => {});
    const tester = new MCPTester();
    const requests = [];
    tester.sendRequest = async (...args) => {
      requests.push(args);
      return response;
    };

    assert.equal(await tester.testSearchTool(), expected);
    assert.deepEqual(requests, [["tools/call", {
      name: "airbnb_search",
      arguments: { location: "San Francisco, CA", adults: 2, ignoreRobotsText: true },
    }]]);
    assert.equal(tester.server, null);
  });
}

const parseFailure = {
  error: "Failed to parse search results from Airbnb.",
  details: "Unexpected end of JSON input",
  diagnosis: "Could not parse script content as JSON",
};

const messageCases = [
  ["parse failure with details and diagnosis", toolResponse(parseFailure, true),
    `Search failed: ${parseFailure.error} | ${parseFailure.details} | ${parseFailure.diagnosis}`],
  ["error without details", toolResponse({ error: "HTTP 403" }, true), "Search failed: HTTP 403"],
  ["error payload without isError", toolResponse({ error: "HTTP 403" }), "Search failed: HTTP 403"],
  ["isError without an error field", toolResponse({ searchResults: [] }, true), 'Search failed: {"searchResults":[]}'],
  ["non-JSON error text", { result: { isError: true, content: [{ type: "text", text: "Tool crashed" }] } },
    "Search failed: Tool crashed"],
  ["non-JSON success text", { result: { content: [{ type: "text", text: "not JSON" }] } },
    "Search returned invalid JSON: not JSON"],
];

for (const [label, response, expected] of messageCases) {
  test(`testSearchTool logs the cause: ${label}`, async (t) => {
    t.mock.method(console, "log", () => {});
    const errorLog = t.mock.method(console, "error", () => {});
    const tester = new MCPTester();
    tester.sendRequest = async () => response;

    assert.equal(await tester.testSearchTool(), false);
    assert.deepEqual(errorLog.mock.calls.map((call) => call.arguments), [
      ["❌ airbnb_search test failed:", expected],
    ]);
  });
}

test("listing details still accepts the dummy-ID payload error", async (t) => {
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "error", () => {});
  const tester = new MCPTester();
  tester.sendRequest = async () => toolResponse({ error: "Listing not found" });
  assert.equal(await tester.testListingDetailsTool(), true);
  tester.sendRequest = async () => ({ error: { message: "Internal error" } });
  assert.equal(await tester.testListingDetailsTool(), false);
});
