# Contributing agents

Use Node.js 24 or later and pnpm through Corepack.
Run `corepack pnpm run test:selective` for full validation, including build, lint, typechecking, the full Vitest suite, `spec:check` and `docs:check`.
The maintainer also uses an independent review before merging.
See [development and testing](CONTRIBUTING.md#development-and-testing) for setup and individual commands.
Do not add hosted checks for pull requests or pushes, and see [releases](CONTRIBUTING.md#releases) for the checks that gate publication.
Read the canonical test-quality rules in the verification skill.
Follow the bstack Non-negotiables in /bstack-mode.
The project test contract is in [change recipe and tests](docs/design.md#change-recipe-and-tests) and [verification](CONTRIBUTING.md#verification).
Each test names one behaviour and covers boundaries and failures.
Tests drive the CLI entry point or transport against the fake Tenable upstream and synthetic fixtures, never a live tenant or credential.
For credentials, the closed transport and write guards, follow [the design](docs/design.md) and [safety](docs/safety.md).
Inventory evidence never enables executable commands.
Keys use SecretRefs and the origin is exactly `https://cloud.tenable.com`.
Without a write setting the key's Tenable role decides, and named writes keep preview, exact confirmation and a durable redacted journal, as [configuration](docs/configuration.md#writes-and-secrets) and [raw API behavior](docs/behavior.md#raw-api) describe.
An empty or malformed `TENABLE_AXI_READ_ONLY` fails closed with `CONFIG_INVALID`.
Keep this public repository free of credentials, customer data, private paths and internal infrastructure details; see [public repository hygiene](CONTRIBUTING.md#public-repository-hygiene).
