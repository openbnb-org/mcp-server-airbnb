import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const DEADLINE_MS = 1000;
const GIVE_UP_MS = 5000;

// Runs in the server process before dist/index.js. Every request is sent to the
// loopback server below, and only the 30 second page timer is shortened.
const preload = (origin) => `
  const { fetch, setTimeout } = globalThis;
  globalThis.fetch = (url, init) => fetch(${JSON.stringify(origin)} + new URL(url).pathname, init);
  globalThis.setTimeout = (callback, ms, ...args) =>
    setTimeout(callback, ms === 30000 ? ${DEADLINE_MS} : ms, ...args);
`;

const TOOLS = [
  {
    name: "airbnb_search",
    args: (page) => ({ location: page }), // requests /s/<page>/homes
    presentation: {
      staysSearch: {
        results: {
          searchResults: [{ demandStayListing: { id: btoa("StayListing:42") } }],
          paginationInfo: {},
        },
      },
    },
    assertPage: (result) => assert.deepEqual(result.searchResults.map(({ id }) => id), ["42"]),
  },
  {
    name: "airbnb_listing_details",
    args: (page) => ({ id: page }), // requests /rooms/<page>
    presentation: {
      stayProductDetailPage: {
        sections: { sections: [{ sectionId: "POLICIES_DEFAULT", section: { title: "House rules" } }] },
      },
    },
    assertPage: (result) =>
      assert.deepEqual(result.details, [{ id: "POLICIES_DEFAULT", title: "House rules" }]),
  },
];

const html = ({ presentation }) =>
  `<script id="data-deferred-state-0" type="application/json">${JSON.stringify({
    niobeClientData: [["query", { data: { presentation } }]],
  })}</script>`;

// How the loopback server answers, keyed by the <page> part of the path.
const PAGES = {
  complete: (res, body) => res.end(body),
  "two-parts": (res, body) => {
    res.write(body.slice(0, 40));
    setTimeout(() => res.end(body.slice(40)), 100);
  },
  "no-headers": () => {},
  "silent-body": (res, body) => res.write(body.slice(0, 40)),
  "trickling-body": (res) => {
    const drip = setInterval(() => res.write(" "), 50);
    res.on("close", () => clearInterval(drip));
  },
  "dropped-body": (res, body) => res.write(body.slice(0, 40), () => res.destroy()),
  unavailable: (res) => res.writeHead(503).end(),
};

describe("page request deadline", { concurrency: true }, () => {
  let pages;
  let client;

  before(async () => {
    pages = createServer((req, res) => {
      const [, prefix, page] = req.url.split("/");
      PAGES[page](res, html(TOOLS[prefix === "s" ? 0 : 1]));
    });
    await new Promise((resolve) => pages.listen(0, "127.0.0.1", resolve));

    const script = preload(`http://127.0.0.1:${pages.address().port}`);
    client = new Client({ name: "page-body-timeout-test", version: "0.0.0" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [
          "--import",
          `data:text/javascript,${encodeURIComponent(script)}`,
          fileURLToPath(new URL("../dist/index.js", import.meta.url)),
        ],
        env: { IGNORE_ROBOTS_TXT: "true", DISABLE_GEOCODING: "true" },
        stderr: "ignore",
      }),
    );
  });

  after(async () => {
    await client?.close();
    pages.closeAllConnections();
    pages.close();
  });

  for (const tool of TOOLS) {
    const call = async (page) => {
      const result = await client.callTool(
        { name: tool.name, arguments: tool.args(page) },
        undefined,
        { timeout: GIVE_UP_MS },
      );
      return { isError: result.isError, ...JSON.parse(result.content[0].text) };
    };

    for (const page of ["no-headers", "silent-body", "trickling-body"]) {
      test(`${tool.name}: ${page} ends with the timeout error`, async () => {
        const result = await call(page);
        assert.equal(result.isError, true);
        assert.equal(result.error, "Request timeout after 30000ms");
      });
    }

    for (const page of ["complete", "two-parts"]) {
      test(`${tool.name}: ${page} page is parsed`, async () => {
        const result = await call(page);
        assert.equal(result.isError, false);
        tool.assertPage(result);
      });
    }

    test(`${tool.name}: an HTTP error keeps its message`, async () => {
      const result = await call("unavailable");
      assert.equal(result.isError, true);
      assert.equal(result.error, "HTTP 503: Service Unavailable");
    });

    test(`${tool.name}: a dropped body is not reported as a timeout`, async () => {
      const result = await call("dropped-body");
      assert.equal(result.isError, true);
      assert.doesNotMatch(result.error, /timeout/);
    });
  }
});
