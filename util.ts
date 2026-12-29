/**
 * Decode a `demandStayListing.id`: base64 of `"StayListing:<numeric id>"` or
 * `"DemandStayListing:<numeric id>"`.
 *
 * `Buffer.from(x, "base64")` accepts noncanonical encodings, including ignored
 * characters outside the alphabet. Validation applies to the decoded value:
 * require a supported entity prefix and an ASCII numeric id, with no suffix.
 * This is not strict base64 validation. Return undefined for unusable values
 * so callers retain the card without an invented id or URL.
 */
export function decodeListingId(encoded: unknown): string | undefined {
  if (typeof encoded !== "string" || encoded.length === 0) return undefined;
  let decoded: string;
  try {
    decoded = Buffer.from(encoded, "base64").toString("utf8");
  } catch {
    return undefined;
  }
  const match = /^(?:DemandStayListing|StayListing):([0-9]+)$/.exec(decoded);
  return match && match[0] === decoded ? match[1] : undefined;
}

/**
 * Pull the price breakdown out of a search result while it still has structure.
 *
 * Preserve ordered descriptions and price strings from the line groups, with
 * discount and total types when Airbnb supplies a recognized __typename.
 * Keep a before-taxes accessibility label verbatim when supplied; absence does
 * not establish whether taxes are included.
 *
 * MUST be called before `cleanObject`, which strips the `__typename` this reads.
 * Returns null when there is nothing structured to report.
 */
export function extractPriceBreakdown(raw: any): any | null {
  const groups = raw?.structuredDisplayPrice?.explanationData?.priceDetails;
  if (!Array.isArray(groups) || groups.length === 0) return null;

  const TYPES: Record<string, string> = {
    DiscountedExplanationLineItem: "discount",
    HighlightExplanationLineItem: "total",
  };

  const lineItems: any[] = [];
  let note: string | undefined;

  for (const group of groups) {
    const items = Array.isArray(group?.items) ? group.items : [];
    for (const item of items) {
      const description = typeof item?.description === "string" ? item.description : undefined;
      const price = typeof item?.priceString === "string" ? item.priceString : undefined;
      if (!description && !price) continue;
      const type = typeof item?.__typename === "string" && Object.prototype.hasOwnProperty.call(TYPES, item.__typename)
        ? TYPES[item.__typename] : undefined;
      lineItems.push({
        ...(description ? { description } : {}),
        ...(price ? { price } : {}),
        ...(type ? { type } : {}),
      });
      // e.g. "$2,522.00 total before taxes"
      if (typeof item.accessibilityLabel === "string" && /before taxes/i.test(item.accessibilityLabel)) {
        note = item.accessibilityLabel;
      }
    }
  }

  if (lineItems.length === 0) return null;
  return { lineItems, ...(note ? { note } : {}) };
}

/**
 * Flatten one Airbnb search result into a shallow object.
 *
 * The payload Airbnb ships is shaped for a React tree, not for a reader. A single
 * result spends most of its bytes on structure rather than information:
 *
 *   - `demandStayListing.id` encodes a supported listing prefix and id, so it restates
 *     the id we already extract
 *   - the listing name arrives at
 *     `demandStayListing.description.name.localizedStringWithTranslationPreference`,
 *     which costs more in key names than the name itself
 *   - `explanationData.title` is the constant string "Price details", repeated once
 *     per result
 *   - `mapSecondaryLine` and `secondaryLine` are usually empty strings
 *
 * None of that survives contact with a consumer, and for an MCP server the consumer
 * is a context window. Returns only keys that have a value, so absent fields cost
 * nothing rather than serializing as null.
 */
export function compactSearchResult(raw: any, baseUrl: string, priceBreakdown?: any): any {
  if (!raw || typeof raw !== "object") return raw;

  const listing = raw.demandStayListing ?? {};
  const id = decodeListingId(listing.id);

  const coordinate = listing.location?.coordinate ?? {};
  const price = raw.structuredDisplayPrice ?? {};

  // priceDetails arrives with a trailing ", " from the array flattening upstream.
  const priceDetails =
    typeof price.explanationData?.priceDetails === "string"
      ? price.explanationData.priceDetails.replace(/,\s*$/, "")
      : undefined;

  const out: Record<string, any> = {
    id,
    url: id ? `${baseUrl}/rooms/${id}` : undefined,
    name: listing.description?.name?.localizedStringWithTranslationPreference,
    layout: raw.structuredContent?.primaryLine,
    badges: raw.badges,
    rating: raw.avgRatingA11yLabel,
    price: price.primaryLine?.accessibilityLabel,
    priceDetails,
    latitude: coordinate.latitude,
    longitude: coordinate.longitude,
  };

  for (const key of Object.keys(out)) {
    const v = out[key];
    if (v === undefined || v === null || v === "") delete out[key];
  }

  // The structured breakdown supersedes the flattened priceDetails string when
  // one is available, so compact mode gains fidelity rather than trading it away.
  if (priceBreakdown) {
    delete out.priceDetails;
    out.priceBreakdown = priceBreakdown;
  }
  return out;
}

export function cleanObject(obj: any) {
  Object.keys(obj).forEach(key => {
    if (obj[key] == null || key === "__typename") {
      delete obj[key];
    } else if (typeof obj[key] === "object") {
      cleanObject(obj[key]);
    }
  });
}

export function diagnoseJsonPath(data: any, path: string[]): string {
  let current = data;
  for (const key of path) {
    if (current == null || typeof current !== 'object') {
      return `Path broken at '${key}': parent is ${current === null ? 'null' : typeof current}`;
    }
    if (!(key in current)) {
      const available = Object.keys(current).slice(0, 10).join(', ');
      return `Key '${key}' not found. Available keys: [${available}]`;
    }
    current = current[key];
  }
  return 'Path valid';
}

export function pickBySchema(obj: any, schema: any): any {
  if (typeof obj !== 'object' || obj === null) return obj;
  
  // If the object is an array, process each item
  if (Array.isArray(obj)) {
    return obj.map(item => pickBySchema(item, schema));
  }
  
  const result: Record<string, any> = {};
  for (const key in schema) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      const rule = schema[key];
      // If the rule is true, copy the value as-is
      if (rule === true) {
        result[key] = obj[key];
      }
      // If the rule is an object, apply the schema recursively
      else if (typeof rule === 'object' && rule !== null) {
        result[key] = pickBySchema(obj[key], rule);
      }
    }
  }
  return result;
}

export function flattenArraysInObject(input: any, inArray: boolean = false): any {
  if (Array.isArray(input)) {
    // Process each item in the array with inArray=true so that any object
    // inside the array is flattened to a string.
    const flatItems = input.map(item => flattenArraysInObject(item, true));
    return flatItems.join(', ');
  } else if (typeof input === 'object' && input !== null) {
    if (inArray) {
      // When inside an array, ignore the keys and flatten the object's values.
      const values = Object.values(input).map(value => flattenArraysInObject(value, true));
      return values.join(': ');
    } else {
      // When not in an array, process each property recursively.
      const result: Record<string, any> = {};
      for (const key in input) {
        if (Object.prototype.hasOwnProperty.call(input, key)) {
          result[key] = flattenArraysInObject(input[key], false);
        }
      }
      return result;
    }
  } else {
    // For primitives, simply return the value.
    return input;
  }
}

/**
 * Airbnb moved several PDP sections to client-side rendering. Their entries under
 * `presentation.stayProductDetailPage.sections.sections` still exist, still report
 * sectionContentStatus COMPLETE, but carry a `section` object containing nothing but
 * `__typename`. AMENITIES_DEFAULT and HIGHLIGHTS_DEFAULT are both in that state, so
 * the schema-driven extraction returns an empty shell rather than failing loudly.
 *
 * The content now lives on a sibling branch of the same payload:
 *   niobeClientData[i][1].data.node.pdpPresentation
 *
 * Returns null when the branch is absent, so callers fall back to whatever the
 * section tree gave them rather than losing data if Airbnb moves it again.
 */
export function findPdpPresentation(clientData: any): any | null {
  const entries = clientData?.niobeClientData;
  if (!Array.isArray(entries)) return null;
  for (const entry of entries) {
    const pdp = entry?.[1]?.data?.node?.pdpPresentation;
    if (pdp && typeof pdp === "object") return pdp;
  }
  return null;
}

/**
 * Amenity groups, preserving each item's `available` flag.
 *
 * The flag is the whole point: Airbnb renders unavailable amenities struck through,
 * and a listing that advertises air conditioning in its description while carrying
 * `available: false` on the amenity is the exact case a reader needs to catch.
 * Grouping by availability makes that impossible to skim past, where a flat list of
 * titles would quietly assert the opposite of the truth.
 */
export function extractAmenities(pdp: any): any | null {
  const groups = pdp?.amenities?.seeAllAmenitiesGroups;
  if (!Array.isArray(groups) || groups.length === 0) return null;

  const label = (a: any, markUnavailable: boolean) => {
    const title = a?.title;
    if (!title) return null;
    // Airbnb has shipped this as both a plain string and a { text } object.
    const sub = typeof a?.subtitle === "string" ? a.subtitle : a?.subtitle?.text;
    const base = sub ? `${title} (${sub})` : title;
    return markUnavailable && a?.available === false ? `${base} — unavailable` : base;
  };

  const mapped = groups
    .map((group: any) => {
      const items = Array.isArray(group?.amenities) ? group.amenities : [];
      // Airbnb files struck-through amenities under a group of their own ("Not
      // included"), where the category name already carries the meaning and marking
      // each item would just repeat it. A group holding both is the case that needs
      // help: the name cannot speak for every item, so the unavailable ones say it
      // themselves rather than reading as amenities the listing offers.
      const mixed =
        items.some((a: any) => a?.available === false) &&
        items.some((a: any) => a?.available !== false);
      const amenities = items.map((a: any) => label(a, mixed)).filter(Boolean);
      return amenities.length ? { title: group?.title, amenities } : null;
    })
    .filter(Boolean);

  if (!mapped.length) return null;

  return {
    ...(pdp?.amenities?.title ? { title: pdp.amenities.title } : {}),
    seeAllAmenitiesGroups: mapped,
  };
}

/**
 * Turn `[{ title: "Bathroom", amenities: [...] }, ...]` into `{ Bathroom: [...], ... }`.
 *
 * The category is the useful part of an amenity list, and as an array element its title
 * survives only as a prefix inside one long joined string — a consumer that wants the
 * bathroom amenities has to parse them back out, and cannot tell a category boundary
 * from a comma inside a category. As an object key it is addressable directly, and
 * flattenArraysInObject leaves top-level keys alone, so each category flattens to its
 * own string. Airbnb's own "Not included" group lands here like any other category.
 *
 * Applied to both the section tree and the recovered pdpPresentation content so the two
 * paths cannot disagree about the shape. Untitled groups fall back to "Other" rather
 * than being dropped, and duplicate titles merge instead of overwriting.
 */
export function keyAmenityGroups(section: any): any {
  if (section === null || typeof section !== "object" || Array.isArray(section)) return section;

  const groups = section.seeAllAmenitiesGroups;
  if (!Array.isArray(groups)) return section;

  const keyed: Record<string, any[]> = {};
  for (const group of groups) {
    const items = Array.isArray(group?.amenities) ? group.amenities : [];
    if (!items.length) continue;
    const key = group?.title || "Other";
    keyed[key] = keyed[key] ? keyed[key].concat(items) : items;
  }

  return { ...section, seeAllAmenitiesGroups: keyed };
}

// Normalize a localized field to its string across all known shapes:
// plain string | { localizedContent } | { text }
function localizedStr(v: any): string | undefined {
  const s = typeof v === "string" ? v : v?.localizedContent ?? v?.text;
  // Anything non-string would stringify to "[object Object]" downstream; an empty
  // string must read as missing so the legacy key below still gets its turn.
  return typeof s === "string" && s !== "" ? s : undefined;
}

export function extractHighlights(pdp: any): any | null {
  const highlights = pdp?.highlights;
  if (!Array.isArray(highlights) || highlights.length === 0) return null;
  const mapped = highlights
    .map((h: any) => {
      // Live payloads now use headline/body; older ones used title/subtitle. Accept both.
      const title = localizedStr(h?.headline) ?? localizedStr(h?.title);
      // Interpolating first would turn a missing title into the literal string
      // "null: Free parking on premises", which .filter(Boolean) cannot catch.
      if (!title) return null;
      const sub = localizedStr(h?.body) ?? localizedStr(h?.subtitle);
      return sub ? `${title}: ${sub}` : title;
    })
    .filter(Boolean);

  return mapped.length ? { highlights: mapped } : null;
}

export const DEFAULT_BASE_URL = "https://www.airbnb.com";

export function isAirbnbOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return false;
    }
    return (
      /^(?:[a-z0-9-]+\.)*airbnb\.[a-z]{2,}(?:\.[a-z]{2,})?$/i.test(url.hostname) ||
      url.hostname === "localhost" ||
      url.hostname === "127.0.0.1"
    );
  } catch {
    return false;
  }
}

export function normalizeBaseUrl(value: string | undefined | null): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

export function detectDomainHandoff(html: string): string | null {
  if (typeof html !== "string" || html.length > 8192) {
    return null;
  }
  const match = html.match(/<form[^>]+action="(https?:\/\/[^"]*\/v2\/domain_switch\/handoff)"/i);
  if (!match) {
    return null;
  }
  try {
    const origin = new URL(match[1]).origin;
    return isAirbnbOrigin(origin) ? origin : null;
  } catch {
    return null;
  }
}

export function rewriteUrlOrigin(urlStr: string, newOrigin: string): string {
  const u = new URL(urlStr);
  const base = new URL(newOrigin);
  u.protocol = base.protocol;
  u.host = base.host;
  return u.toString();
}
