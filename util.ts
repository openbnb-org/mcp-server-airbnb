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

/** Finite personCapacity on pdpPresentation; null when missing/non-numeric. */
export function extractOccupancy(pdp: any): any | null {
  const capacity = pdp?.personCapacity;
  if (typeof capacity !== "number" || !Number.isFinite(capacity)) return null;
  return { personCapacity: capacity };
}

/**
 * bookingPrefetchData lives on section-tree metadata, not pdpPresentation.
 * Walks niobeClientData like findPdpPresentation — index 0 is not guaranteed.
 */
export function findBookingPrefetchData(clientData: any): any | null {
  const entries = clientData?.niobeClientData;
  if (!Array.isArray(entries)) return null;
  for (const entry of entries) {
    const prefetch =
      entry?.[1]?.data?.presentation?.stayProductDetailPage?.sections?.metadata
        ?.bookingPrefetchData;
    if (prefetch && typeof prefetch === "object") return prefetch;
  }
  return null;
}

export function extractCancellationPolicies(prefetch: any): any | null {
  const policies = prefetch?.cancellationPolicies;
  if (!Array.isArray(policies) || policies.length === 0) return null;

  const mapped = policies
    .map((p: any) => {
      // Airbnb has shipped both snake_case (legacy) and camelCase keys.
      const name =
        p?.localized_cancellation_policy_name ??
        p?.localizedCancellationPolicyName ??
        null;
      if (!name) return null;

      const description =
        typeof p?.book_it_module_tooltip === "string"
          ? p.book_it_module_tooltip
          : typeof p?.bookItModuleTooltip === "string"
            ? p.bookItModuleTooltip
            : null;

      const priceType =
        p?.cancellation_policy_price_type ??
        p?.cancellationPolicyPriceType ??
        null;

      // Price field names vary and are often absent from the initial SSR payload.
      const price =
        p?.price ??
        p?.displayPrice?.amount ??
        p?.structuredDisplayPrice?.primaryLine?.price ??
        p?.optionalityPriceDetail?.price ??
        null;

      return {
        name,
        ...(description ? { description } : {}),
        ...(priceType ? { priceType } : {}),
        ...(price != null && price !== "" ? { price } : {}),
      };
    })
    .filter(Boolean);

  return mapped.length ? { cancellationPolicies: mapped } : null;
}

/** POLICIES_DEFAULT house rules: full sections first, then short preview list. */
export function extractHouseRules(policiesSection: any): any | null {
  if (!policiesSection || typeof policiesSection !== "object") return null;

  const label = (item: any) => {
    const title = item?.title;
    if (!title) return null;
    const sub =
      typeof item?.subtitle === "string"
        ? item.subtitle
        : item?.subtitle?.text;
    return sub ? `${title}: ${sub}` : title;
  };

  const sections = policiesSection.houseRulesSections;
  if (Array.isArray(sections) && sections.length > 0) {
    const mapped = sections
      .map((sec: any) => {
        const items = Array.isArray(sec?.items) ? sec.items : [];
        const labeled = items.map(label).filter(Boolean);
        return labeled.length ? { title: sec?.title, items: labeled } : null;
      })
      .filter(Boolean);

    if (mapped.length) {
      return {
        ...(policiesSection.title ? { title: policiesSection.title } : {}),
        ...(policiesSection.houseRulesTitle
          ? { houseRulesTitle: policiesSection.houseRulesTitle }
          : {}),
        houseRulesSections: mapped,
      };
    }
  }

  const preview = policiesSection.houseRules;
  if (Array.isArray(preview) && preview.length > 0) {
    const items = preview.map(label).filter(Boolean);
    if (items.length) {
      return {
        ...(policiesSection.houseRulesTitle
          ? { title: policiesSection.houseRulesTitle }
          : {}),
        houseRules: items,
      };
    }
  }

  return null;
}
