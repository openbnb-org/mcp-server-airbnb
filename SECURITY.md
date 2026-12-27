# Security policy

## Reporting a vulnerability

Please **don't open a public issue** for a security problem. Report it privately instead:

- **On GitHub (preferred):** [report a vulnerability](https://github.com/openbnb-org/mcp-server-airbnb/security/advisories/new), or open the **Security** tab and click **Report a vulnerability**. Only the maintainers can see your report.
- **By email:** aniket@openbnb.org, if you don't have a GitHub account.

Please include:

- the version you tested (`npm view @openbnb/mcp-server-airbnb version` shows the latest)
- steps to reproduce it, or a proof of concept
- what an attacker could do with it

We'll confirm we've received your report, keep you updated while we work on a fix, and credit you in the published advisory unless you'd rather not be named.

## Supported versions

Security fixes go into the latest release only. If you're on an older version, update to the latest before reporting.

## Scope

**In scope:** the code in this repository, as published in:

- the npm package [`@openbnb/mcp-server-airbnb`](https://www.npmjs.com/package/@openbnb/mcp-server-airbnb)
- the Claude Desktop bundle (`.mcpb`) attached to each [GitHub Release](https://github.com/openbnb-org/mcp-server-airbnb/releases)
- the workflows in [`.github/workflows`](.github/workflows) that build and publish them

For context, the server runs on your own machine and needs no account or credentials. It stores nothing and only sends requests to `airbnb.com` and to the geocoders listed under [External Services](README.md#external-services).

**Out of scope:**

- **The hosted [openbnb.ai](https://openbnb.ai/) service.** It's a separate service and isn't covered by this policy; contact it through openbnb.ai.
- **Airbnb itself.** Report problems with Airbnb's site or apps to Airbnb's own security program.
- **Known vulnerabilities in dependencies** that don't affect this server. Dependabot already tracks published advisories for this repo's dependencies.
