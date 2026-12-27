[![downloads](https://img.shields.io/npm/dm/@openbnb/mcp-server-airbnb)](https://www.npmjs.com/package/@openbnb/mcp-server-airbnb)

# Airbnb MCP Server

An MCP server for searching Airbnb listings and getting listing details from Claude Desktop, Claude Code, Cursor and other MCP clients. It runs locally on your machine. Claude on the web and mobile, ChatGPT, Grok and Muse only connect to remote MCP servers, so for those use the hosted version at [openbnb.ai](https://openbnb.ai/). Unofficial: not affiliated with Airbnb, Inc.

---

## 🚀 Prefer not to run a local server? Try [openbnb.ai](https://openbnb.ai/)

> **👉 [openbnb.ai](https://openbnb.ai/) is a hosted MCP server that solves the same problem — searching Airbnb listings — without any local setup.**

If you don't want to deal with installing and running this server yourself, **[openbnb.ai](https://openbnb.ai/)** is a separate, fully-hosted alternative you can connect to directly from your MCP client. It goes beyond what this open-source server offers:

- ✅ **Works in Claude on the web and mobile, ChatGPT, Grok and Muse** — they can't run local servers like this one, but they connect to openbnb.ai
- ✅ **Map view** — search results appear on a map with listing cards in Claude and ChatGPT, not just plain text
- ✅ **What's around each listing** — Google Maps lookups for nearby places, walking, driving, biking or transit times, and directions
- ✅ **Zero setup** — no Node, no `npx`, no config files, no updates to manage
- ✅ **Free to start** — no card needed
- ✅ **Advanced filters** — richer search controls beyond the base tools here
- ✅ **Managed & maintained** — kept running for you

Head to **[openbnb.ai](https://openbnb.ai/)** for setup instructions and the connection details for your MCP client.

If you'd rather run the open-source server locally, read on.

---

## Features

### 🔍 Advanced Search Capabilities
- **Location-based search** with support for cities, states, and regions
- **International location support** via client-side geocoding, so non-US queries (e.g. "Paris, France", "Copenhagen, Denmark") return results in the right city
- **Google Maps Place ID** integration for precise location targeting
- **Property type filtering** for entire homes, private rooms, shared rooms, or hotel rooms
- **Date filtering** with check-in and check-out date support
- **Guest configuration** including adults, children, infants, and pets
- **Price range filtering** with minimum and maximum price constraints
- **Pagination support** for browsing through large result sets

### 🏠 Detailed Property Information
- **Comprehensive listing details** including amenities, policies, and highlights
- **Location information** with coordinates and neighborhood details
- **House rules and policies** for informed booking decisions
- **Property descriptions** and key features
- **Direct links** to Airbnb listings for easy booking

### 💬 Guest Reviews
- **Full-text reviews** with reviewer name, date, language, and host responses
- **Server-side keyword search** so agents can answer questions like "any reviews mentioning noise?" without scanning everything
- **Tag filtering** by Airbnb's AI-generated review categories (Cleanliness, Location, Hospitality, etc.)
- **Pagination** through listings with hundreds of reviews

### 🛡️ Security & Compliance
- **Robots.txt compliance** with configurable override for testing
- **Request timeout management** to prevent hanging requests
- **Enhanced error handling** with detailed logging
- **Rate limiting awareness** and respectful API usage
- **Secure configuration** through MCPB user settings

## Installation

### For Claude Desktop
This extension is packaged as an MCP Bundle (`.mcpb`) file. To install:

1. Download the `.mcpb` file from the [latest release](https://github.com/openbnb-org/mcp-server-airbnb/releases/latest)
2. Open the file — Claude Desktop will show an installation dialog
3. Configure the extension settings as needed

To ignore robots.txt, open Claude Desktop settings, navigate to the extension, and enable the **Ignore robots.txt** toggle.

### For Claude Code

Make sure [Node.js](https://nodejs.org/) 22 or newer is installed, then run:

```bash
claude mcp add airbnb -- npx -y @openbnb/mcp-server-airbnb
```

To ignore robots.txt for all requests, add `--ignore-robots-txt` to the end of that command.

### For Claude on the web and mobile, ChatGPT, Grok and Muse

These can't run this server: they only connect to remote MCP servers by URL, and this one runs locally. Use the hosted version at **[openbnb.ai](https://openbnb.ai/)** instead.

### For Cursor and other MCP clients

Before starting make sure [Node.js](https://nodejs.org/) 22 or newer is installed on your desktop for `npx` to work.
1. Go to: Cursor Settings > Tools & Integrations > New MCP Server

2. Add one of the following to your `mcp.json`:
    ```json
    {
      "mcpServers": {
        "airbnb": {
          "command": "npx",
          "args": [
            "-y",
            "@openbnb/mcp-server-airbnb"
          ]
        }
      }
    }
    ```

    To ignore robots.txt for all requests, use this version with `--ignore-robots-txt` args

    ```json
    {
      "mcpServers": {
        "airbnb": {
          "command": "npx",
          "args": [
            "-y",
            "@openbnb/mcp-server-airbnb",
            "--ignore-robots-txt"
          ]
        }
      }
    }
    ```
3. Restart.


## Configuration

The extension provides the following user-configurable options:

### Ignore robots.txt
- **Type**: Boolean (checkbox)
- **Default**: `false`
- **Description**: Bypass robots.txt restrictions when making requests to Airbnb
- **Recommendation**: Keep disabled unless needed for testing purposes

### Disable third-party geocoding
- **Type**: Boolean (checkbox)
- **Environment variable**: `DISABLE_GEOCODING`
- **Default**: `false`
- **Description**: Skip the Photon/Nominatim geocoding step and let Airbnb resolve the location string on its own. Enabling this restores the pre-PR behavior — every search goes only to `airbnb.com`, no third-party calls.
- **Recommendation**: Keep disabled unless you specifically need zero third-party outbound traffic. With it enabled, non-US searches could return incorrect results. See [External Services](#external-services).

### Airbnb base URL
- **Type**: String
- **Environment variable**: `AIRBNB_BASE_URL`
- **Default**: `https://www.airbnb.com`
- **Description**: Optional Airbnb country-domain origin (for example `https://www.airbnb.co.in` or `https://www.airbnb.co.uk`). When unset, the server starts on `https://www.airbnb.com` and automatically detects Airbnb's country-domain handoff stub (`<form action="https://www.<country-domain>/v2/domain_switch/handoff">`), switches the active domain (and fetches `robots.txt` for that origin if needed), and retries the request. The switch lasts until the server restarts.
- **Recommendation**: Leave blank unless you want to pin a specific Airbnb country domain. When set, the server never switches domains: if Airbnb hands a request off elsewhere, the tool returns an error naming that domain. Invalid non-empty values are logged and treated as unset, so the server starts on `https://www.airbnb.com` and can still switch automatically.

## Tools

### `airbnb_search`

Search for Airbnb listings with comprehensive filtering options.

**Parameters:**
- `location` (required): Location to search (e.g., "San Francisco, CA"). When supplied without `placeId`, the server geocodes this string client-side via Photon/Nominatim — see [External Services](#external-services).
- `placeId` (optional): Google Maps Place ID. Overrides `location` and skips client-side geocoding entirely (no third-party calls).
- `checkin` (optional): Check-in date in YYYY-MM-DD format
- `checkout` (optional): Check-out date in YYYY-MM-DD format
- `adults` (optional): Number of adults (default: 1)
- `children` (optional): Number of children (default: 0)
- `infants` (optional): Number of infants (default: 0)
- `pets` (optional): Number of pets (default: 0)
- `minPrice` (optional): Minimum price per night
- `maxPrice` (optional): Maximum price per night
- `cursor` (optional): Pagination cursor for browsing results
- `propertyType` (optional): Filter by property type — `entire_home`, `private_room`, `shared_room`, or `hotel_room`
- `ignoreRobotsText` (optional): Override robots.txt for this request

**Returns:**
- Search results with property details, pricing, and direct links
- Pagination information for browsing additional results
- Search URL for reference

### `airbnb_listing_details`

Get detailed information about a specific Airbnb listing.

**Parameters:**
- `id` (required): Airbnb listing ID
- `checkin` (optional): Check-in date in YYYY-MM-DD format
- `checkout` (optional): Check-out date in YYYY-MM-DD format
- `adults` (optional): Number of adults (default: 1)
- `children` (optional): Number of children (default: 0)
- `infants` (optional): Number of infants (default: 0)
- `pets` (optional): Number of pets (default: 0)
- `ignoreRobotsText` (optional): Override robots.txt for this request

**Returns:**
- Detailed property information including:
  - Location details with coordinates
  - Amenities and facilities, as `seeAllAmenitiesGroups` — an object keyed by amenity category, so a category can be addressed directly. Amenities Airbnb shows struck through arrive under its own `"Not included"` category:

    ```json
    {
      "seeAllAmenitiesGroups": {
        "Bathroom": "Hair dryer",
        "Heating and cooling": "AC - split type ductless system, Heating",
        "Not included": "Dryer, Hot water"
      }
    }
    ```
  - House rules and policies
  - Property highlights and descriptions
  - Direct link to the listing

### `airbnb_listing_reviews`

Fetch guest reviews for a specific listing, with optional server-side keyword search and tag filtering.

**Parameters:**
- `id` (required): Airbnb listing ID
- `query` (optional): Free-text keyword search across review content (e.g. `"noise"`, `"air conditioning"`, `"wifi"`). Multi-word queries supported. Matched terms are returned wrapped in `<mark>` tags inside `comments`. Combines with `tagName`. Note: Airbnb's search is literal — it won't match synonyms (e.g. `"noise"` will not match `"loud"`); for exhaustive scans, omit `query` and search the full reviews client-side.
- `tagName` (optional): Filter to a single Airbnb-tagged category. Use the uppercase `name` from the `reviewTags` field of the response, e.g. `"CLEANLINESS"`, `"LOCATION"`, `"HOSPITALITY"`, `"WALKABILITY"`, `"PARKING"`, `"VIEW"`. Combines with `query`.
- `limit` (optional): Maximum number of reviews to return. Omit to fetch all matching reviews (popular listings can have hundreds — token-heavy).
- `offset` (optional): Number of reviews to skip before returning (default: 0). Use with `limit` for paging.
- `sortingPreference` (optional): `MOST_RECENT` (default), `BEST_QUALITY`, `RATING_DESC`, or `RATING_ASC`. `MOST_RECENT` gives a fair cross-section; `BEST_QUALITY` is Airbnb's default and surfaces positive reviews first.
- `ignoreRobotsText` (optional): Override robots.txt for this request

**Returns:**
- `total` — total review count for the listing (or filtered subset)
- `returned` — number of reviews in this response
- `reviewTags` — Airbnb's AI-generated category tags with counts (use the `name` for the `tagName` filter)
- `reviews` — array of `{id, createdAt, language, reviewer, comments, hostResponse}`

## Technical Details

### Architecture
- **Runtime**: Node.js 22+
- **Protocol**: Model Context Protocol (MCP) via stdio transport
- **Format**: MCP Bundle (MCPB) v0.3
- **Dependencies**: Minimal external dependencies for security and reliability

### External Services

In addition to `airbnb.com`, the server makes geocoding requests to two third-party services to translate location queries into accurate map bounding boxes. This bypasses Airbnb's own server-side geocoder, which produces incorrect results for many non-US queries (e.g. "Paris, France" lands in Vendée; "Copenhagen, Denmark" lands in Wisconsin).

| Service | Endpoint | Used for | Notes |
| --- | --- | --- | --- |
| [Photon](https://photon.komoot.io/) | `photon.komoot.io` | Primary geocoder, called on every search without `placeId` | Free OSM-based service hosted by Komoot. One request per search. |
| [Nominatim](https://nominatim.openstreetmap.org/) | `nominatim.openstreetmap.org` | Fallback geocoder, called only when Photon does not return a bounding box | Subject to the [OSMF usage policy](https://operations.osmfoundation.org/policies/nominatim/) (max ~1 req/sec). |

Each search sends only the `location` string from the request to the geocoder — no other request fields, no IP geolocation, no tracking identifiers. The location string itself is, of course, the same string the user typed.

**Opting out:** there are two ways to skip the geocoders:

- **Per-request:** supply an explicit `placeId`. When `placeId` is present, the server uses Airbnb's own place lookup directly with no third-party calls.
- **Globally:** set the environment variable `DISABLE_GEOCODING=true`. The server will skip Photon/Nominatim entirely and pass the raw location string to Airbnb. This restores the pre-PR behavior for every search and guarantees zero third-party outbound traffic — at the cost of broken results for non-US locations that Airbnb's own geocoder mishandles. Defaults to `false`.

If a geocoder is unreachable or returns no result, the server falls back to sending the location string to Airbnb directly, exactly as it did before — so the worst case for an outage is that international searches degrade to the previous (broken) behavior, not that the search fails entirely.

### Error Handling
- Comprehensive error logging with timestamps
- Graceful degradation when Airbnb's page structure changes
- Timeout protection for network requests
- Detailed error messages for troubleshooting

### Security Measures
- Robots.txt compliance by default
- Request timeout limits
- Input validation and sanitization
- Secure environment variable handling
- No sensitive data storage

### Performance
- Efficient HTML parsing with Cheerio
- Request caching where appropriate
- Minimal memory footprint
- Fast startup and response times

## Compatibility

- **Platforms**: macOS, Windows, Linux
- **Node.js**: 18.0.0 or higher
- **Claude Desktop**: 0.10.0 or higher
- **Other MCP clients**: Compatible with any MCP-supporting application

## Development

### Building from Source

```bash
# Install dependencies
npm install

# Build the project
npm run build

# Watch for changes during development
npm run watch
```

### Testing

```bash
# Build, then run the offline suite
npm test
```

`npm test` runs the offline unit suite under `test/*.test.mjs` — no network access, safe for CI and for every install.

```bash
# Build, then drive the built server over stdio against the real site
npm run test:live
```

`npm run test:live` calls the tools for real:

- `test-extension.js` — MCP handshake, tool listing, a search, listing details, and the geocoding paths (Photon, Nominatim fallback)
- `test-amenities.js` — amenity extraction across several live listings, checking that amenities Airbnb strikes through never appear as ones the listing offers

Both hit `airbnb.com` and the geocoders over the network, so they need connectivity and can fail if Airbnb changes its page structure — that's the point of them, but it also means they aren't suitable as an unattended CI gate.

The server can also be run directly:

```bash
# Run with robots.txt compliance (default)
node dist/index.js

# Run with robots.txt ignored (for testing)
node dist/index.js --ignore-robots-txt
```

### Releasing

Publishing a GitHub Release runs [`release.yml`](.github/workflows/release.yml), which publishes that version everywhere at once.

1. **Bump the version in a PR.** Run `npm version 0.4.0 --no-git-tag-version`; it also updates `manifest.json` and `server.json`. Commit, open a PR, and merge it.
2. **Create a GitHub Release** with a new tag `v0.4.0` on `main`. For versions like `0.4.0-rc.1`, tick **Set as a pre-release**.
3. **Approve the `release` deployment** when GitHub asks. The **stage** job then:
   - checks that the tag is on `main` and matches all three version fields
   - runs the tests, validates `server.json`, and builds the `.mcpb` bundle
   - stages the package on npm with provenance. Nothing is public yet. Pre-releases are staged under the `next` tag, so `latest` is unchanged.
4. **Approve the staged version on npmjs.com** under **Staged Packages**, with 2FA. The **go-live** job is waiting for this. Once the version is live, it:
   - attaches the `.mcpb` bundle to the release
   - updates the [MCP Registry](https://registry.modelcontextprotocol.io) entry `io.github.openbnb-org/mcp-server-airbnb` (skipped for pre-releases)

If you reject the staged version on npm, nothing is released. **go-live** waits up to about 6 hours. If it times out or fails, approve on npm and then use **Re-run failed jobs**, which reruns only **go-live**.

## Legal and Ethical Considerations

- **Respect Airbnb's Terms of Service**: This extension is for legitimate research and booking assistance
- **Robots.txt Compliance**: The extension respects robots.txt by default
- **Rate Limiting**: Be mindful of request frequency to avoid overwhelming Airbnb's servers
- **Data Usage**: Only extract publicly available information for legitimate purposes

## Support

- **Issues**: Report bugs and feature requests on [GitHub Issues](https://github.com/openbnb-org/mcp-server-airbnb/issues)
- **Documentation**: Additional documentation available in the repository
- **Community**: Join discussions about MCP and MCPB development

## License

MIT License - see [LICENSE](LICENSE) file for details.

## Contributing

Contributions are welcome! Please read the contributing guidelines and submit pull requests for any improvements.

---

**Note**: This extension is not affiliated with Airbnb, Inc. It is an independent tool designed to help users search and analyze publicly available Airbnb listings.
