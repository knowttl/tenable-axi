# Safety and permissions

Without a write setting, the Tenable role of the selected key decides what it may read and write, for file and environment profiles alike.
Settings only restrict, and [hosted runs](configuration.md#hosted-runs) keep their closed defaults.
Only the exact origin `https://cloud.tenable.com` is supported.

## Write gates

`writes.allowWrites: false` refuses named and raw writes, previews included.
An exact `writes.operations` list allows only those named writes, and an empty list allows none.
For example, list only `initiatives-create` to preview or create initiatives and nothing else.
See the [settings table](configuration.md#writes-and-secrets) for every combination.
Export creation is a read and needs no write setting. See [inventory exports](behavior.md#inventory-exports).
Run a named write without `--execute` to inspect its redacted preview.
After reviewing the target and effect, repeat with `--execute --confirm '<exact preview confirmation>'`.
`--dry-run` is explicit preview and excludes `--execute`.
When a host supplies `TENABLE_AXI_CREDENTIAL_REVISION`, the confirmation is bound to a SHA-256 of that credential ID and revision.
A confirmation from a different credential or revision is refused with `CREDENTIAL_CHANGED` before any upstream request or journal intent; preview again to obtain a new confirmation.
The [`TENABLE_AXI_READ_ONLY` override](configuration.md#selection-and-environment) applies independently of profile write settings.
The durable private journal records redacted intent before a single send.
Unknown outcomes for named writes include audit IDs and read-back guidance; reconcile them before retrying.
Writes never replay automatically.
State re-reads narrow races but do not provide atomic comparison where the API has no conditional writes.

| Family | Operation IDs for `writes.operations` | Details |
| --- | --- | --- |
| Exposure Response | `initiatives-create/update/delete`, `combinations-create/update/delete` (one exact ID per verb) | [Exposure Response](behavior.md#exposure-response) |
| Platform tags | Exact operation ID from the ledger for each category, value or assignment mutation | [Platform tags](behavior.md#platform-tags) |

## Raw writes

See [raw API behavior](behavior.md#raw-api) for passthrough controls, immediate sends and unknown outcomes.

## Upstream permissions

CLI configuration never grants Tenable permissions or entitlements.
HTTP 403 to a read returns `PERMISSION_DENIED` with “Not licensed or not permitted for this key” and documented privilege advice.
A definite HTTP 401 or 403 to a write says Tenable refused the write and nothing was changed, with Tenable's redacted reason.
In a hosted run without a `showSecrets` setting, a 403 to a write leaves Tenable's reason out.
Inventory needs `EXPOSURE_MANAGEMENT.INVENTORY.INVENTORY.READ`.
Inventory exports, including their creation, need the Basic [16] role or `EXPOSURE_MANAGEMENT.INVENTORY.INVENTORY.EXPORT`.
Attack exports, including their creation, need the Basic [16] role or `EXPOSURE_MANAGEMENT.ATTACK_PATH.ATTACK_PATH.WRITE`.
Connector logs have elevated permissions; their denial does not imply ordinary inventory users need Administrator.
See the [complete permission ledger](design.md#complete-operation-ledger) and [command reference](commands.md).

## Credential boundaries

Credentials use environment/file SecretRefs and private file checks; see [configuration](configuration.md).
Routes that create or show the keys this tool uses stay refused, and keys are never accepted as CLI values.
Named and raw write payloads may carry security administration fields for the key's role to decide, but never fields that set API keys, and hosted runs keep refusing security administration routes and fields.
Raw API paths are validated and stay on the exact origin; alternate origin and TLS bypass are not exposed.
Raw JSON answers on stdout follow the secrets switch, while `--out` files and other answers hold the exact bytes.
Read [raw API behavior](behavior.md#raw-api) before saving or sharing them.
Secret values in other output follow the [showSecrets switch](configuration.md#writes-and-secrets).
Export downloads validate, redact and atomically publish to a new output path without overwrite.
See [behavior](behavior.md) for operation-specific payload, continuation and download limits.
