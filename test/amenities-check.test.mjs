import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { extractAmenities, flattenArraysInObject, keyAmenityGroups } from "../dist/util.js";

const RUNNER = fileURLToPath(new URL("../test-amenities.js", import.meta.url));
const HILLTOP = "53610715";

// Stands in for dist/index.js inside a temp directory: it answers the two requests
// the runner sends from a file, and never touches the network or the real server.
const STUB = `
const replies = require("../replies.json");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");
  if (msg.id === 1) reply({});
  if (msg.id === 2) reply({ content: [{ type: "text", text: JSON.stringify(replies[msg.params.arguments.id]) }] });
});
`;

const has = (title, subtitle) => ({ title, subtitle, available: true });
const lacks = (title, subtitle) => ({ title, subtitle, available: false });

// Built with the server's own helpers, so the strings are the ones it really sends.
function listing(categories) {
  const seeAllAmenitiesGroups = Object.entries(categories).map(([title, amenities]) => ({ title, amenities }));
  const section = extractAmenities({ amenities: { seeAllAmenitiesGroups } });
  return { details: [{ id: "AMENITIES_DEFAULT", ...flattenArraysInObject(keyAmenityGroups(section)) }] };
}

const HEATING = "Heating and cooling";
const HEALTHY = { [HEATING]: [has("Central air conditioning")] };

// Runs the check with `categories` as the Hilltop listing, the one that must offer
// central air conditioning. The other two listings stay healthy.
function check(categories) {
  const dir = mkdtempSync(join(tmpdir(), "amenities-check-"));
  try {
    mkdirSync(join(dir, "dist"));
    writeFileSync(join(dir, "dist", "index.js"), STUB);
    const replies = {
      [HILLTOP]: listing(categories),
      "1576852203737322823": listing(HEALTHY),
      "1425762021690163826": listing(HEALTHY),
    };
    writeFileSync(join(dir, "replies.json"), JSON.stringify(replies));
    const run = spawnSync(process.execPath, [RUNNER], { cwd: dir, encoding: "utf8", timeout: 30000 });
    const hilltop = run.stdout.split("\n=== ")[1] ?? "";
    const fails = hilltop.split("\n").filter((l) => l.startsWith("  FAIL:")).map((l) => l.trim());
    return { status: run.status, stdout: run.stdout, hilltop, fails };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const conflict = (name) => `FAIL: "${name}" is excluded but also listed as offered`;
const MISSING = 'FAIL: expected to find "Central air conditioning"';

function assertPasses(result) {
  assert.deepEqual(result.fails, [], result.stdout);
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.stdout, /all cases passed/);
}

function assertFails(result, fails) {
  assert.deepEqual(result.fails, fails, result.stdout);
  assert.equal(result.status, 1, result.stdout);
}

test("a listing with nothing excluded passes", () => {
  const result = check(HEALTHY);
  assertPasses(result);
  assert.match(result.hilltop, /unavailable: none/);
  assert.match(result.hilltop, /A\/C: available/);
});

for (const heading of ["Not included", "What's not offered"]) {
  test(`"${heading}": excluded items the listing does not also offer pass`, () => {
    const result = check({ ...HEALTHY, [heading]: [lacks("Dryer"), lacks("Hot water")] });
    assertPasses(result);
    assert.ok(result.hilltop.includes(`unavailable: ${heading} -> Dryer, Hot water`), result.stdout);
  });

  test(`"${heading}": an item both offered and excluded fails`, () => {
    const result = check({ ...HEALTHY, Bathroom: [has("Dryer")], [heading]: [lacks("Dryer")] });
    assertFails(result, [conflict("Dryer")]);
  });

  test(`"${heading}": an expected amenity that is only excluded fails`, () => {
    const result = check({ [HEATING]: [has("Heating")], [heading]: [lacks("Central air conditioning")] });
    assertFails(result, [MISSING]);
  });

  test(`"${heading}": a subtitle on the excluded item does not hide a conflict`, () => {
    const excluded = [lacks("Dryer", "No dryer on site")];
    for (const offered of [has("Dryer"), has("Dryer", "In unit, free")]) {
      const result = check({ ...HEALTHY, "Bedroom and laundry": [offered], [heading]: excluded });
      assertFails(result, [conflict("Dryer (No dryer on site)")]);
    }
  });

  test(`"${heading}": an offered item with a qualifier still offers the excluded one`, () => {
    for (const [name, offered] of [
      ["TV", "TV with standard cable"],
      ["Wifi", "Wifi – 100 Mbps"],
      ["AC", "AC - split type ductless system"],
    ]) {
      const result = check({ ...HEALTHY, Entertainment: [has(offered)], [heading]: [lacks(name)] });
      assertFails(result, [conflict(name)]);
    }
  });
}

test("a subtitle on an item marked unavailable does not hide a conflict", () => {
  const result = check({
    ...HEALTHY,
    Bathroom: [has("Hair dryer"), lacks("Dryer", "In unit, free")],
    "Bedroom and laundry": [has("Dryer")],
  });
  assertFails(result, [conflict("Dryer (In unit, free)")]);
});

test("an excluded item with a qualifier is not the plain item", () => {
  assertPasses(check({ ...HEALTHY, Entertainment: [has("TV")], "Not included": [lacks("TV with standard cable")] }));
});

test("an expected amenity offered with a qualifier passes", () => {
  assertPasses(check({ [HEATING]: [has("Central air conditioning – set by the host")] }));
});

test("an expected amenity that is absent fails", () => {
  assertFails(check({ [HEATING]: [has("Ceiling fan")] }), [MISSING]);
});

test("an expected amenity marked unavailable in a mixed group is not offered", () => {
  const result = check({ [HEATING]: [has("Heating"), lacks("Central air conditioning")] });
  assertFails(result, [MISSING]);
  assert.match(result.hilltop, /A\/C: not listed as available/);
  assert.ok(result.hilltop.includes(`unavailable: ${HEATING} -> Central air conditioning`), result.stdout);
});

test("an item marked unavailable in one group and offered in another fails", () => {
  const result = check({
    ...HEALTHY,
    Bathroom: [has("Hair dryer"), lacks("Dryer")],
    "Bedroom and laundry": [has("Dryer")],
  });
  assertFails(result, [conflict("Dryer")]);
});

test("an excluded item offered with a subtitle fails", () => {
  const result = check({
    ...HEALTHY,
    "Bedroom and laundry": [has("Dryer", "In unit, free")],
    "Not included": [lacks("Dryer")],
  });
  assertFails(result, [conflict("Dryer")]);
});

test("an item with commas in its subtitle is compared whole", () => {
  const essentials = ["Essentials", "Towels, bed sheets, soap, and toilet paper"];
  const result = check({ ...HEALTHY, Bathroom: [has(...essentials)], "Not included": [lacks(...essentials)] });
  assertFails(result, [conflict("Essentials (Towels, bed sheets, soap, and toilet paper)")]);
});

test("a longer name that contains an excluded one is a different amenity", () => {
  assertPasses(check({
    ...HEALTHY,
    Bathroom: [has("Body soap")],
    "Kitchen and dining": [has("Hot water kettle")],
    "Not included": [lacks("Hot water"), lacks("Essentials", "Towels, bed sheets, soap, and toilet paper")],
  }));
});

test("the same item offered twice passes", () => {
  assertPasses(check({ ...HEALTHY, Bathroom: [has("Hair dryer")], "Bedroom and laundry": [has("Hair dryer")] }));
});

test("an expected amenity offered with a subtitle passes", () => {
  assertPasses(check({ [HEATING]: [has("Central air conditioning", "Set by the host, all rooms")] }));
});
