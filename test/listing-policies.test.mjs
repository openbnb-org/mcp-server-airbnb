import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { findPdpPresentation } from "../dist/util.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/pdp-presentation.json", import.meta.url)));

test("listing details preserve populated sections and expose policies once, offline", { timeout: 20000 }, async () => {
  const section = (sectionId, value) => ({ sectionId, section: value });
  const populated = [
    section("POLICIES_DEFAULT", fixture.policiesSection),
    section("HIGHLIGHTS_DEFAULT", { highlights: ["Existing highlight"] }),
    section("AMENITIES_DEFAULT", { seeAllAmenitiesGroups: [{ title: "Kitchen", amenities: [{ title: "Existing oven" }] }] }),
  ];
  const payload = (sections, pdp, prefetch) => ({ niobeClientData: [[null, { data: {
    node: { pdpPresentation: pdp },
    presentation: { stayProductDetailPage: { sections: { sections, metadata: { bookingPrefetchData: prefetch } } } },
  } }]] });
  const cases = {
    populated: payload(populated, { ...findPdpPresentation(fixture.healthy), personCapacity: 10 }, fixture.bookingPrefetch),
    missing: payload([], {}, {}),
    malformed: payload([section("POLICIES_DEFAULT", { title: "Keep this title", houseRulesSections: [{ items: null }], houseRules: [null, {}] })], { personCapacity: "10" }, { cancellationPolicies: [null, {}, 42] }),
    malformedPreview: payload([section("POLICIES_DEFAULT", { title: "Keep this title", houseRules: [null, {}] })], null, null),
    previewWithSubtitle: payload([section("POLICIES_DEFAULT", { title: "Keep this title", houseRules: [{ title: "Quiet hours", subtitle: "10 PM - 7 AM" }] })], null, null),
    preview: payload([section("POLICIES_DEFAULT", { title: "Keep this title", ...fixture.policiesPreviewOnly })], null, null),
  };
  // Replace every fetch in the child; no request can reach Airbnb or the network.
  const bootstrap = `const cases = ${JSON.stringify(cases)};
    globalThis.fetch = async (url) => {
      const key = new URL(url).pathname.split('/').pop();
      if (!Object.hasOwn(cases, key)) throw new Error('Unexpected offline URL: ' + url);
      return new Response('<script id="data-deferred-state-0">' + JSON.stringify(cases[key]) + '</script>');
    };`;
  const transport = new StdioClientTransport({ command: process.execPath, args: [
    "--import", `data:text/javascript;base64,${Buffer.from(bootstrap).toString("base64")}`,
    "dist/index.js", "--ignore-robots-txt",
  ], stderr: "pipe" });
  transport.stderr?.on("data", () => {});
  const client = new Client({ name: "offline-policies-test", version: "1.0.0" });
  try {
    await client.connect(transport);
    const details = async (id) => {
      const out = await client.callTool({ name: "airbnb_listing_details", arguments: { id } });
      assert.equal(out.isError, false, JSON.stringify(out));
      return JSON.parse(out.content[0].text).details;
    };
    const out = await details("populated");
    for (const id of ["POLICIES_DEFAULT", "OCCUPANCY", "CANCELLATION_POLICY"]) {
      assert.equal(out.filter((s) => s.id === id).length, 1, id);
    }
    const rules = out.find((s) => s.id === "POLICIES_DEFAULT");
    assert.equal(rules.title, "Things to know");
    assert.equal(rules.houseRules, undefined);
    assert.equal(rules.houseRulesSections,
      "Checking in and out: Check-in after 3:00 PM, Checkout before 11:00 AM, Self check-in with smart lock, " +
      "During your stay: 10 guests maximum, No pets, Quiet hours: 11:00 PM - 7:00 AM, No parties or events, No smoking");
    for (const { title } of fixture.policiesSection.houseRules) {
      assert.equal(JSON.stringify(rules).split(title).length - 1, 1, title);
    }
    assert.equal(rules.cancellationPolicyTitle, "Cancellation policy");
    assert.equal(rules.houseRulesTitle, "House rules");
    assert.equal(out.find((s) => s.id === "OCCUPANCY").personCapacity, 10);
    assert.match(out.find((s) => s.id === "CANCELLATION_POLICY").cancellationPolicies, /Refundable/);
    assert.deepEqual(out.find((s) => s.id === "HIGHLIGHTS_DEFAULT"), { id: "HIGHLIGHTS_DEFAULT", highlights: "Existing highlight" });
    assert.deepEqual(out.find((s) => s.id === "AMENITIES_DEFAULT"), { id: "AMENITIES_DEFAULT", seeAllAmenitiesGroups: { Kitchen: "Existing oven" } });
    assert.deepEqual(await details("missing"), []);
    const malformed = await details("malformed");
    assert.deepEqual(malformed.map((s) => s.id), ["POLICIES_DEFAULT"]);
    assert.equal(malformed[0].title, "Keep this title");
    assert.equal(malformed[0].houseRules, undefined);
    assert.deepEqual(await details("malformedPreview"), [{ id: "POLICIES_DEFAULT", title: "Keep this title" }]);
    assert.deepEqual(await details("previewWithSubtitle"), [{ id: "POLICIES_DEFAULT", title: "Keep this title", houseRules: "Quiet hours: 10 PM - 7 AM" }]);
    const preview = await details("preview");
    assert.equal(preview.length, 1);
    assert.equal(preview[0].title, "Keep this title");
    assert.equal(preview[0].houseRules, "Check-in after 4:00 PM, 7 guests maximum");
  } finally {
    await client.close();
  }
});
