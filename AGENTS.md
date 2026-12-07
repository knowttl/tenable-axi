# Contributing agents

Use Node.js 24 or later and pnpm through Corepack.
Commands live in `package.json`; see [development and testing](CONTRIBUTING.md#development-and-testing) for the build, lint, `spec:check` and `docs:check` steps.
Run `corepack pnpm run test:selective` while iterating and `corepack pnpm test` for the full suite.
Do not add a hosted test workflow; see [releases](CONTRIBUTING.md#releases) for hosted publication checks.
Read the canonical test-quality rules in the verification skill.
Follow the bstack Non-negotiables in /bstack-mode.
The project test contract is in [change recipe and tests](docs/design.md#change-recipe-and-tests) and [verification](CONTRIBUTING.md#verification).
Each test names one behaviour and covers boundaries and failures.
Tests drive the CLI entry point or transport against the fake Tenable upstream and synthetic fixtures, never a live tenant or credential.
For credentials, the closed transport and write guards, follow [the design](docs/design.md) and [safety](docs/safety.md).
Inventory evidence never enables executable commands.
Keys use SecretRefs and the origin is exactly `https://cloud.tenable.com`.
Named writes need configured scope, preview, exact confirmation and a durable redacted journal; see [raw API behavior](docs/behavior.md#raw-api) for `raw write`.
An empty or malformed `TENABLE_AXI_READ_ONLY` fails closed with `CONFIG_INVALID`.
Keep this public repository free of credentials, customer data, private paths and internal infrastructure details; see [public repository hygiene](CONTRIBUTING.md#public-repository-hygiene).
