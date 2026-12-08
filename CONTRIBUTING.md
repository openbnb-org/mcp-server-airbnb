# Contributing

Thanks for helping improve the Airbnb MCP server. This repository is the open-source server that runs locally. The hosted [openbnb.ai](https://openbnb.ai/) is a separate service and isn't developed here.

## Before you start

- **For anything bigger than a small fix, open an issue first.** That way we can agree on the approach before you spend time on code.
- **Security problems:** don't open a public issue. See [SECURITY.md](SECURITY.md).

## Set up

You need Node.js 22 or newer.

```bash
git clone https://github.com/openbnb-org/mcp-server-airbnb.git
cd mcp-server-airbnb
npm ci
npm test
```

`npm test` compiles the TypeScript into `dist/` and runs the offline tests. To try the server in an MCP client, point the client at `node /path/to/mcp-server-airbnb/dist/index.js`.

## Where things are

| Path | What it is |
|---|---|
| `index.ts` | The MCP server: tool definitions, and the requests to Airbnb and the geocoders |
| `util.ts` | Helpers that find and extract data from Airbnb's pages, covered by the offline tests |
| `test/*.test.mjs` | Offline tests. They run against the compiled `dist/` |
| `test/fixtures/` | Trimmed copies of Airbnb page data that the offline tests use |
| `test-extension.js`, `test-amenities.js` | Live tests against the real site (`npm run test:live`) |
| `manifest.json` | Manifest for the Claude Desktop bundle (`.mcpb`) |
| `server.json` | The server's entry in the MCP Registry |

## Testing

- **`npm test`** runs offline, with no network access. CI runs it on Node 22, 24 and 26 for every pull request, and it has to pass before a PR can merge.
- **`npm run test:live`** calls the real Airbnb site and the geocoders. Run it when you change how pages are parsed or how requests are made. A scheduled job also runs it on `main` every day.
- **If you change how Airbnb data is parsed,** add or update a test in `test/`. If the test needs page data, add a fixture to `test/fixtures/` that contains only the part of the page your test uses.

## Pull requests

- **One change per pull request.** Small PRs get reviewed sooner.
- **Write the PR title as a commit message.** PRs are squash-merged, so the title becomes the commit on `main`. Use the same style as the history: `fix: …`, `feat: …`, `docs: …`, `chore: …` or `ci: …`.
- **On your first PR, CI waits for a maintainer** to approve the workflow run. That's a GitHub safeguard for first-time contributors, not a problem with your PR.
- **Don't change version numbers.** Maintainers bump them when releasing; see [Releasing](README.md#releasing).

## Be gentle with Airbnb and the geocoders

- **Keep requests to a minimum.** Don't add parallel requests, or retries without backoff.
- **Keep robots.txt respected by default.** Ignoring it (`--ignore-robots-txt`) must stay something users opt into.
- **Photon and Nominatim are free community services.** Nominatim's [usage policy](https://operations.osmfoundation.org/policies/nominatim/) allows at most about one request per second and requires an identifying User-Agent, which the server already sends.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
