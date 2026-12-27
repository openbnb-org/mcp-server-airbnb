import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import robotsParser from "robots-parser";

// Load the actual check without starting the stdio server or fetching robots.txt.
const source = readFileSync(new URL("../index.ts", import.meta.url), "utf8");
const constants = source.match(/^const USER_AGENT = .*$/gm);
const start = source.indexOf("function isPathAllowed");
const end = source.indexOf("async function fetchAirbnbPage", start);
assert.ok(constants?.length === 1 && start >= 0 && end > start);
const checkSource = stripTypeScriptTypes([...constants, source.slice(start, end)].join("\n"));

const DEFAULT_ORIGIN = "https://www.airbnb.com";

function checkerFor(rulesByOrigin, activeBaseUrl = DEFAULT_ORIGIN) {
  const robotsTxtByOrigin = new Map(Object.entries(rulesByOrigin).map(
    ([origin, rules]) => [origin, rules.length ? ["User-agent: *", ...rules].join("\n") : ""]
  ));
  return runInNewContext(`${checkSource}\nisPathAllowed`, { URL, robotsParser, robotsTxtByOrigin, robotsTxtBodyTimedOut: new Set(), activeBaseUrl, log() {} });
}

function checker(...rules) {
  return checkerFor({ [DEFAULT_ORIGIN]: rules });
}

// Build paths the way the search and listing handlers do.
function requestPath(pathname, params = {}) {
  const url = new URL(`https://www.airbnb.com${pathname}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.append(key, value);
  return url.pathname + url.search;
}

const search = requestPath("/s/Paris--France/homes", { adults: "1" });
const listing = requestPath("/rooms/12345", { check_in: "2030-01-01" });

test("paths robots.txt allows are allowed", () => {
  for (const isPathAllowed of [checker("Allow: /"), checker("Disallow: /account")]) {
    assert.equal(isPathAllowed(search), true);
    assert.equal(isPathAllowed(listing), true);
  }
});

test("explicit disallow rules still block, and the longest match wins", () => {
  const isPathAllowed = checker("Disallow: /s/", "Allow: /s/Paris--France/");
  assert.equal(isPathAllowed(requestPath("/s/Rome--Italy/homes")), false);
  assert.equal(isPathAllowed(search), true);
  assert.equal(isPathAllowed(listing), true);
});

test("rules are matched against the query string", () => {
  const isPathAllowed = checker("Disallow: /*?*cursor=");
  assert.equal(isPathAllowed(search), true);
  assert.equal(isPathAllowed(requestPath("/s/Paris--France/homes", { adults: "1", cursor: "abc=" })), false);
});

test("percent-encoding is preserved", () => {
  const accented = checker("Disallow: /s/São-Paulo/");
  assert.equal(accented(requestPath(`/s/${encodeURIComponent("São-Paulo")}/homes`)), false);
  assert.equal(accented(requestPath("/s/Sao-Paulo/homes")), true);

  // An encoded slash is part of the listing id, not a path separator.
  const nested = checker("Disallow: /rooms/a/b");
  assert.equal(nested(requestPath(`/rooms/${encodeURIComponent("a/b")}`)), true);
  assert.equal(nested(requestPath("/rooms/a/b")), false);
});

test("input that is not an exact same-origin path is not allowed", () => {
  const isPathAllowed = checker("Allow: /");
  for (const path of [
    "https://evil.example/rooms/1",
    "http://www.airbnb.com/rooms/1",
    "//evil.example/rooms/1",
    "/\\evil.example/rooms/1",
    "/\t/evil.example/rooms/1",
    "@evil.example/rooms/1",
    ".evil.example/rooms/1",
    "//",
    "/account/../rooms/1",
    "rooms/1",
    "",
  ]) {
    assert.equal(isPathAllowed(path), false, JSON.stringify(path));
  }
});

test("everything is allowed when robots.txt could not be fetched", () => {
  assert.equal(checker()(search), true);
});

test("each origin is checked against its own robots.txt", () => {
  const india = "https://www.airbnb.co.in";
  const rules = { [DEFAULT_ORIGIN]: ["Disallow: /s/"], [india]: ["Disallow: /rooms/"] };
  const isPathAllowed = checkerFor(rules);
  assert.equal(isPathAllowed(search), false);
  assert.equal(isPathAllowed(listing), true);
  assert.equal(isPathAllowed(search, india), true);
  assert.equal(isPathAllowed(listing, india), false);

  // Without an explicit origin, the active domain's rules apply.
  assert.equal(checkerFor(rules, india)(search), true);
  assert.equal(checkerFor(rules, india)(listing), false);
});
