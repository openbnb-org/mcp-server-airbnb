// End-to-end: spawn the built server over stdio and call airbnb_listing_details for real.
import { spawn } from "node:child_process";

const CASES = [
  { id: "53610715", name: "Hilltop, Rhododendron OR", expect: "Central air conditioning" },
  { id: "1576852203737322823", name: "Secluded 5BR, Rhododendron OR", expect: null },
  { id: "1425762021690163826", name: "Cedar Creek Escape, Amboy WA", expect: null },
];

function call(id) {
  return new Promise((resolve, reject) => {
    const proc = spawn("node", ["dist/index.js", "--ignore-robots-txt"], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let buf = "";
    let toolCallSent = false;
    const timer = setTimeout(() => { proc.kill(); reject(new Error("timeout")); }, 60000);

    const send = (o) => proc.stdin.write(JSON.stringify(o) + "\n");

    proc.stdout.on("data", (d) => {
      buf += d.toString();
      for (const line of buf.split("\n")) {
        if (!line.trim().startsWith("{")) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }

        // The id-1 reply, not a fixed sleep, is what says the server is ready.
        if (msg.id === 1 && !toolCallSent) {
          toolCallSent = true;
          send({ jsonrpc: "2.0", method: "notifications/initialized" });
          send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: {
            name: "airbnb_listing_details", arguments: { id, ignoreRobotsText: true } } });
          continue;
        }

        if (msg.id === 2) {
          clearTimeout(timer);
          proc.kill();
          if (msg.error) {
            reject(new Error(`JSON-RPC error: ${JSON.stringify(msg.error)}`));
            return;
          }
          const text = msg.result?.content?.[0]?.text;
          if (!text) {
            reject(new Error(`malformed tools/call response: ${JSON.stringify(msg)}`));
            return;
          }
          resolve(JSON.parse(text));
        }
      }
    });
    proc.on("error", reject);

    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
      protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
  });
}

// The two headings Airbnb has been seen to give its group of excluded amenities.
const EXCLUDED_HEADING = /not (included|offered)/i;
// The server adds this to an unavailable item whose group also holds available ones.
const UNAVAILABLE = " — unavailable";
// Items arrive joined with ", " and a "(subtitle)" can hold commas of its own, so only a
// comma outside parentheses ends an item. A title that contains ", " stays ambiguous.
const splitItems = (list) => list.split(/, (?![^()]*\))/).filter(Boolean);
// A "(subtitle)" describes an item and is not part of its name.
const titleOf = (item) => item.replace(/ \(.*$/, "");
// What can follow a name in an offered title: "TV with standard cable", "Wifi – 100 Mbps".
const QUALIFIER = / (?:with|–|-) .*$/;

let failures = 0;
for (const c of CASES) {
  process.stdout.write(`\n=== ${c.name} (${c.id}) ===\n`);
  let out;
  try {
    out = await call(c.id);
  } catch (e) {
    console.log("  CALL FAILED:", e.message);
    failures++;
    continue;
  }
  if (out.error) { console.log("  ERROR:", out.error); failures++; continue; }

  const am = (out.details || []).find((d) => d.id === "AMENITIES_DEFAULT");
  if (!am || !am.seeAllAmenitiesGroups) {
    console.log("  FAIL: no amenities returned");
    failures++;
    continue;
  }
  // One object keyed by amenity category, each value a flattened string. Airbnb's
  // group of excluded amenities is just another category.
  const groups = am.seeAllAmenitiesGroups;
  const isCategoryMap =
    groups !== null && typeof groups === "object" && !Array.isArray(groups) &&
    Object.values(groups).every((x) => typeof x === "string");
  if (!isCategoryMap) {
    console.log(`  FAIL: seeAllAmenitiesGroups is not a category->string map, got ${Array.isArray(groups) ? "array" : typeof groups}`);
    failures++;
    continue;
  }
  console.log(`  categories: ${Object.keys(groups).join(", ")}`);

  // An item is excluded if its category is, or if it is marked unavailable itself.
  const offered = [];
  const excluded = [];
  const unavailable = [];
  for (const [heading, list] of Object.entries(groups)) {
    const lacking = [];
    for (const item of splitItems(list)) {
      const marked = item.endsWith(UNAVAILABLE);
      const name = marked ? item.slice(0, -UNAVAILABLE.length) : item;
      if (marked || EXCLUDED_HEADING.test(heading)) lacking.push(name);
      else offered.push(name);
    }
    if (lacking.length) unavailable.push(`${heading} -> ${lacking.join(", ")}`);
    excluded.push(...lacking);
  }
  console.log(`  unavailable: ${unavailable.length ? unavailable.join(" ; ") : "none"}`);

  const heat = Object.entries(groups).find(([k]) => /heating and cooling/i.test(k));
  const heatOffered = heat ? splitItems(heat[1]).filter((i) => !i.endsWith(UNAVAILABLE)).join(", ") : "";
  const ac = /air conditioning|\bac\b|heat pump|mini.?split|ductless/i.exec(heatOffered);
  console.log("  A/C:", ac ? `available ("${ac[0]}")` : "not listed as available");

  // Match whole names, not substrings: "Hot water" is not "Hot water kettle". An offered
  // item may add a qualifier to the name. An excluded item's qualifier stays part of it.
  const isOffered = (name) => offered.some((o) => {
    const title = titleOf(o);
    return title === titleOf(name) || title.replace(QUALIFIER, "") === titleOf(name);
  });

  // An amenity the listing lacks must never read as one it offers.
  for (const name of excluded) {
    if (isOffered(name)) {
      console.log(`  FAIL: ${JSON.stringify(name)} is excluded but also listed as offered`);
      failures++;
    }
  }
  if (c.expect && !isOffered(c.expect)) {
    console.log(`  FAIL: expected to find ${JSON.stringify(c.expect)}`);
    failures++;
  }
}

console.log(failures ? `\n${failures} FAILURE(S)` : "\nall cases passed");
process.exit(failures ? 1 : 0);
