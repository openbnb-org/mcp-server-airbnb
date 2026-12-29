import test from "node:test";
import assert from "node:assert/strict";

import { compactSearchResult, decodeListingId } from "../dist/util.js";

const encode = (value) => Buffer.from(value, "utf8").toString("base64");
const BASE = "https://www.airbnb.com";

test("decodeListingId accepts numeric IDs for both listing entities", () => {
  for (const prefix of ["StayListing", "DemandStayListing"]) {
    for (const id of ["0", "00123", "1700894224964602838"]) {
      assert.equal(decodeListingId(encode(`${prefix}:${id}`)), id);
    }
  }
});

test("decodeListingId rejects other entities and malformed decoded values", () => {
  for (const value of [
    "OtherListing:123", "Corrupt:123", "stayListing:123", "XStayListing:123",
    "StayListing:", "DemandStayListing:", "StayListing:abc", "DemandStayListing:12a",
    "StayListing:-123", "StayListing:1.2", "StayListing: 123", "StayListing:123 ",
    "StayListing:123:456", "StayListing123", "StayListing:123\n", "",
  ]) {
    assert.equal(decodeListingId(encode(value)), undefined, JSON.stringify(value));
  }
});

test("decodeListingId rejects unusable input but validates the decoded value", () => {
  for (const input of [undefined, null, 123, {}, "", "!!!", "!!!not-base64!!!"]) {
    assert.equal(decodeListingId(input), undefined, String(input));
  }
  // Buffer ignores characters outside the base64 alphabet; the decoded value
  // remains valid even though the encoded input contains an extra character.
  assert.equal(decodeListingId(`!${encode("StayListing:123")}`), "123");
});

test("compactSearchResult derives IDs and URLs for both listing entities", () => {
  for (const prefix of ["StayListing", "DemandStayListing"]) {
    const id = "1700894224964602838";
    const out = compactSearchResult({ demandStayListing: { id: encode(`${prefix}:${id}`) } }, BASE);
    assert.equal(out.id, id);
    assert.equal(out.url, `${BASE}/rooms/${id}`);
  }
});

test("compactSearchResult omits ID and URL when the decoded value is invalid", () => {
  for (const value of ["OtherListing:123", "StayListing:", "DemandStayListing:abc", "StayListing:123:4"]) {
    const out = compactSearchResult({
      demandStayListing: { id: encode(value) },
      structuredContent: { primaryLine: "2 bedrooms" },
    }, BASE);
    assert.ok(!("id" in out), value);
    assert.ok(!("url" in out), value);
    assert.equal(out.layout, "2 bedrooms");
  }
});
