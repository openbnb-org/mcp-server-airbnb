import test from "node:test";
import assert from "node:assert/strict";
import { findNodeLocation, extractLocationCoordinate, recoverLocationSection } from "../dist/util.js";

// Synthetic location payloads; these do not establish a live Airbnb failure.
const listingId = "1576852203737322823";
const location = { coordinate: { latitude: 45.3535, longitude: -121.9452 } };
const entry = (id, value) => ["StaysPdpReviewsQuery", { data: { node: { id, location: value } } }];
const fx = {
  healthy: { niobeClientData: [["Decoy", { data: {} }], entry(btoa(`StayListing:${listingId}`), location)] },
  locationStubbed: { niobeClientData: [entry(listingId, {})] },
  noLocationBranch: { niobeClientData: [entry(listingId, undefined)] },
};

test("findNodeLocation locates node.location without hardcoding an index", () => {
  assert.ok(findNodeLocation(fx.healthy, listingId));
  assert.equal(findNodeLocation(fx.noLocationBranch, listingId), null);
  assert.equal(findNodeLocation({}, listingId), null);
  assert.equal(findNodeLocation(null, listingId), null);
});

test("extractLocationCoordinate reads a real lat/lng off the node", () => {
  const out = extractLocationCoordinate(findNodeLocation(fx.healthy, listingId));
  assert.deepEqual(out, { lat: 45.3535, lng: -121.9452 });
});

test("extractLocationCoordinate returns null rather than a fabricated pair when stubbed", () => {
  assert.equal(extractLocationCoordinate(findNodeLocation(fx.locationStubbed, listingId)), null);
  assert.equal(extractLocationCoordinate(findNodeLocation(fx.noLocationBranch, listingId)), null);
  assert.equal(extractLocationCoordinate(null), null);
  assert.equal(extractLocationCoordinate({}), null);
});

test("extractLocationCoordinate rejects a half-formed pair (only one of lat/lng present)", () => {
  assert.equal(extractLocationCoordinate({ coordinate: { latitude: 45.3535 } }), null);
  assert.equal(extractLocationCoordinate({ coordinate: { longitude: -121.9452 } }), null);
});

test("recoverLocationSection passes a section with valid lat/lng through untouched", () => {
  const sections = [{ id: "LOCATION_DEFAULT", lat: 1, lng: 2, title: "Where you'll be" }];
  const out = recoverLocationSection(sections, { lat: 45.3535, lng: -121.9452 });
  assert.deepEqual(out, sections);
  assert.notEqual(out[0].lat, 45.3535, "present-and-valid values must win over recovery");
});

test("recoverLocationSection fills in a stubbed LOCATION_DEFAULT section from the recovered coordinate", () => {
  const sections = [{ id: "LOCATION_DEFAULT" }];
  const out = recoverLocationSection(sections, { lat: 45.3535, lng: -121.9452 });
  assert.equal(out.length, 1);
  assert.deepEqual(out[0], { id: "LOCATION_DEFAULT", lat: 45.3535, lng: -121.9452 });
});

test("recoverLocationSection adds LOCATION_DEFAULT when the section is absent entirely", () => {
  const sections = [{ id: "AMENITIES_DEFAULT" }];
  const out = recoverLocationSection(sections, { lat: 45.3535, lng: -121.9452 });
  assert.equal(out.length, 2);
  const loc = out.find((s) => s.id === "LOCATION_DEFAULT");
  assert.deepEqual(loc, { id: "LOCATION_DEFAULT", lat: 45.3535, lng: -121.9452 });
});

test("recoverLocationSection changes nothing when neither source has coordinates", () => {
  const sections = [{ id: "LOCATION_DEFAULT" }];
  const out = recoverLocationSection(sections, null);
  assert.deepEqual(out, sections);
  assert.ok(!("lat" in out[0]), "must omit lat rather than fabricate one");
  assert.ok(!("lng" in out[0]), "must omit lng rather than fabricate one");
});

test("rejects NaN and Infinity coordinates and recovers a NaN-carrying stub", () => {
  assert.equal(extractLocationCoordinate({ coordinate: { latitude: NaN, longitude: -121.9452 } }), null);
  assert.equal(extractLocationCoordinate({ coordinate: { latitude: 45.3535, longitude: Infinity } }), null);

  const sections = [{ id: "LOCATION_DEFAULT", lat: NaN, lng: -121.9452 }];
  const out = recoverLocationSection(sections, { lat: 45.3535, lng: -121.9452 });
  assert.deepEqual(out, [{ id: "LOCATION_DEFAULT", lat: 45.3535, lng: -121.9452 }]);
});

test("findNodeLocation skips another listing even when its coordinates come first", () => {
  const decoy = { coordinate: { latitude: 1, longitude: 2 } };
  const payload = { niobeClientData: [entry(btoa("StayListing:999"), decoy), ...fx.healthy.niobeClientData] };
  assert.equal(findNodeLocation(payload, listingId), location);
  assert.equal(findNodeLocation({ niobeClientData: [entry("999", decoy)] }, listingId), null);
});

test("findNodeLocation requires a recognizable matching listing ID", () => {
  for (const id of [undefined, null, 1576852203737322823, "%%%", btoa(`Review:${listingId}`), btoa(`StayListing:${listingId}:extra`)]) {
    assert.equal(findNodeLocation({ niobeClientData: [entry(id, location)] }, listingId), null);
  }
  for (const id of [listingId, btoa(`StayListing:${listingId}`), btoa(`DemandStayListing:${listingId}`)]) {
    assert.equal(findNodeLocation({ niobeClientData: [entry(id, location)] }, listingId), location);
  }
  assert.equal(findNodeLocation(fx.healthy, ""), null);
});

test("findNodeLocation skips malformed matches without using an unrelated neighbour", () => {
  const incomplete = { coordinate: { latitude: 10 } };
  assert.equal(findNodeLocation({ niobeClientData: [entry(listingId, incomplete), entry("999", location)] }, listingId), null);
  assert.equal(findNodeLocation({ niobeClientData: [null, [], entry(listingId, incomplete), entry(listingId, location)] }, listingId), location);
});

test("coordinate extraction rejects malformed values and accepts zero", () => {
  for (const value of [undefined, null, "45", {}, [], NaN, Infinity, -Infinity]) {
    assert.equal(extractLocationCoordinate({ coordinate: { latitude: value, longitude: 2 } }), null);
    assert.equal(extractLocationCoordinate({ coordinate: { latitude: 1, longitude: value } }), null);
  }
  assert.deepEqual(extractLocationCoordinate({ coordinate: { latitude: 0, longitude: 0 } }), { lat: 0, lng: 0 });
});

test("recovery preserves section metadata and replaces the whole incomplete pair", () => {
  const other = { id: "HIGHLIGHTS_DEFAULT", highlights: "Quiet" };
  for (const stub of [{ lat: 1 }, { lng: 2 }, { lat: "1", lng: 2 }, { lat: 1, lng: Infinity }]) {
    const sections = [other, { id: "LOCATION_DEFAULT", title: "Where", subtitle: "Area", ...stub }];
    const out = recoverLocationSection(sections, { lat: 0, lng: 0 });
    assert.equal(out[0], other);
    assert.deepEqual(out[1], { id: "LOCATION_DEFAULT", title: "Where", subtitle: "Area", lat: 0, lng: 0 });
    assert.deepEqual(sections[1], { id: "LOCATION_DEFAULT", title: "Where", subtitle: "Area", ...stub });
  }
  const valid = { id: "LOCATION_DEFAULT", lat: 0, lng: 0 };
  assert.equal(recoverLocationSection([valid], { lat: 1, lng: 2 })[0], valid);
});

test("recovery ignores an invalid fallback pair", () => {
  const sections = [{ id: "LOCATION_DEFAULT", title: "Where" }];
  for (const pair of [null, {}, { lat: 1 }, { lat: NaN, lng: 2 }, { lat: 1, lng: Infinity }, { lat: "1", lng: 2 }]) {
    assert.equal(recoverLocationSection(sections, pair), sections);
  }
});
