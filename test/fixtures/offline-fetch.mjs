import { readFileSync } from "node:fs";

const pdp = JSON.parse(readFileSync(new URL("./pdp-presentation.json", import.meta.url)));
const badges = JSON.parse(readFileSync(new URL("./search-badges.json", import.meta.url)));

// Replace fetch completely: even an unexpected URL must never reach the network.
globalThis.fetch = async (input) => {
  const url = new URL(input);
  if (url.origin !== "https://www.airbnb.com") throw new Error(`Unexpected URL: ${url}`);
  if (url.pathname === "/robots.txt") return new Response("");

  let data;
  if (url.pathname.startsWith("/s/")) {
    const searchResults = ["guestFavoriteButSuperhost", "guestFavoriteOnly", "textOnlyBadge"].map((key) => ({
      demandStayListing: { id: btoa(`DemandStayListing:${key}`) },
      ...badges[key],
    }));
    data = { niobeClientData: [["Search", { data: { presentation: { staysSearch: {
      results: { searchResults, paginationInfo: { nextPageCursor: "offline-next" } },
    } } } }]] };
  } else if (url.pathname.startsWith("/rooms/")) {
    const key = url.pathname.split("/").pop();
    data = structuredClone(pdp[key]);
    if (!data) throw new Error(`Unknown fixture: ${key}`);
    data.niobeClientData.unshift(["Sections", { data: { presentation: { stayProductDetailPage: {
      sections: { sections: [
        { sectionId: "MEET_YOUR_HOST", section: {} },
        { sectionId: "LOCATION_DEFAULT", section: { lat: 48.41, lng: -114.34, title: "Location" } },
        { sectionId: "AMENITIES_DEFAULT", section: {} },
      ] },
    } } } }]);
  } else {
    throw new Error(`Unexpected URL: ${url}`);
  }
  return new Response(`<script id="data-deferred-state-0" type="application/json">${JSON.stringify(data)}</script>`);
};
