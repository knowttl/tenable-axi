# Contributing

Keep changes focused and describe the problem, resulting behavior, scope, and verification in the pull request.
Follow [the design](docs/design.md); capability evidence does not enable an executable command.
See [README](README.md) for the introduction and [behavior](docs/behavior.md) for the operator contract.

## TypeScript conventions

Use Node.js 24 or later for development, TypeScript with strict checking, ESM, and pnpm with the committed lockfile.
Use `axi-sdk-js` for the CLI boundary and `@toon-format/toon` for stdout encoding.
Keep JSON internally and decode untrusted responses with zod at the boundary.
Validate selected response fields according to the [output contract](docs/design.md#architecture-and-module-depth), tolerate extra upstream fields, and keep command input schemas strict.
Use precise names, caller-shaped domain functions, and one authoritative command catalogue.
Prefer functions that hide a complete responsibility over wrappers that merely forward calls.
Preserve the [transport boundary between raw HTTP and named writes](docs/design.md#transport-contract).
Match existing style and avoid adjacent refactors.
Do not edit generated files or changelogs by hand.

## Verification

Automated tests must work offline with synthetic credentials and our own fixtures and fakes.
Deny external network access and isolate HOME, XDG directories, `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, and filesystem state.
Use the fake transport for domain tests and the fake HTTPS Tenable for critical packaged-CLI journeys.
Follow the bstack verification skill for test-quality rules, and the [change recipe and tests](docs/design.md#change-recipe-and-tests) for this project's contract.
Never require a live tenant, customer data, or a real credential for a test.

Run `corepack pnpm run test:selective` for full validation before review.
It runs `pnpm test`, then `spec:check` and `docs:check`.
`pnpm test` builds the project, runs `lint` (which delegates to `typecheck`), and runs the full Vitest suite in an isolated environment with the process-tree network guard.
Skipped, todo, and focused (`.only`) tests fail validation.
The maintainer uses both full validation and an independent review before merging.
After catalogue changes, follow the [documentation generation commands](#development-and-testing).
Repeat changed async, clock, and I/O tests to detect leaks and order dependence.
Live acceptance is a separate, explicitly authorized manual activity described in T13.

`inventory/specs.json` pins the unmodified bytes under `specs/`.
`docs/design.md` owns the reviewed operation dispositions and planned commands.
After an explicit specification review, run `corepack pnpm run build` and `corepack pnpm run spec:generate` to regenerate the inventory and declarations, then run `spec:check` offline.
Never edit `src/generated/` or `inventory/capabilities.json` by hand.

`src/response-diagnostics.ts` and `test/fixtures/response-diagnostics-vectors.json` are byte copies from [beyondtrust-axi](https://github.com/knowttl/beyondtrust-axi/tree/8a8626a9e1b15d2e23ef484a69176f216d757e7c), guarded by `test/response-diagnostics-contract.test.ts` against `test/fixtures/response-diagnostics-sha256.json`.
Update the canonical helper there and copy it with the vectors and hash manifest here.

## Public repository hygiene

Never commit credentials, authentication headers, tenant responses, customer identifiers, private paths, or internal infrastructure details.
Use public source links and synthetic examples.
Review staged changes for secrets and unintended files before committing.
Keep each full Markdown sentence on its own line.
Use a plain dash instead of an em dash.
Do not add agent co-author trailers automatically.

## Development and testing

Install dependencies and run full validation with Node.js 24 or later and Corepack.

```sh
corepack pnpm install --frozen-lockfile --ignore-scripts --config.confirm-modules-purge=false
corepack pnpm run test:selective
```

Run individual checks as needed during development.

```sh
corepack pnpm run build
node scripts/isolated.ts node bin/tenable-axi.js --help
node scripts/isolated.ts node bin/tenable-axi.js --version
corepack pnpm test
corepack pnpm run lint
corepack pnpm run spec:check
corepack pnpm run docs:check
```

See [verification](#verification) for offline isolation and full-suite verification.
The [capability map](docs/design.md#capability-map) defines planned v1 scope; the generated [inventory](inventory/capabilities.json) records every pinned operation's classification and does not enable execution.
After catalogue changes, rebuild and run `corepack pnpm run docs:generate` to regenerate the command reference and skill.
Tests and manual CLI checks use temporary HOME/XDG directories and synthetic fixtures, with no live tenant or real credentials.
Pull requests are validated locally, and the hosted [release workflow](#releases) runs full validation again before it publishes.


## Releases

Release-please owns versions, tags, release notes and changelog updates.
The release workflow publishes only when release-please creates a release, and only after `corepack pnpm run test:selective` passes on the release tag.
Its `verify` job checks out the tag with read-only repository access, installs the frozen lockfile and runs full validation.
The `publish` job needs `verify` to succeed, then builds and packs the tarball from the same tag.
It publishes the packed tarball with npm provenance through OIDC trusted publishing, with no stored npm token.
Pull requests and ordinary pushes run no hosted checks.

If `verify` fails, nothing is published, and the release tag and GitHub release stay without an npm package.
For a runner or network fault, re-run the failed jobs of that workflow run, which repeats `verify` and then `publish`.
For a real defect, fix it on `main` and merge the next release-please pull request, which verifies and publishes the next version.
Trusted publishing uses `knowttl/tenable-axi` and `.github/workflows/release-please.yml`.
Live acceptance is separate from offline verification and requires explicit authorization.
