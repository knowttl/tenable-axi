# Configuration

Run `tenable-axi config path` to locate configuration and state.
Linux/macOS uses absolute XDG bases or `~/.config/tenable-axi/config.json` and `~/.local/state/tenable-axi`.
Windows uses absolute `APPDATA` and `LOCALAPPDATA`, falling back to `AppData/Roaming` and `AppData/Local` under the home directory, with a `tenable-axi` subdirectory.

## Named profiles

Save this synthetic profile at the reported config path and supply the referenced environment variables through your secret manager:

```json
{
  "version": 1,
  "defaultProfile": "example",
  "profiles": {
    "example": {
      "origin": "https://cloud.tenable.com",
      "accessKey": { "env": "TENABLE_AXI_ACCESS_KEY" },
      "secretKey": { "env": "TENABLE_AXI_SECRET_KEY" }
    }
  }
}
```

```sh
tenable-axi auth status --profile example
tenable-axi doctor --profile example
tenable-axi asset list --profile example --limit 10
```

`auth status` checks locally without printing key values; `doctor` performs bounded module reads.
A configured home reads up to five live exposure cards.
No repository-local credential configuration is discovered automatically.

## Writes and secrets

A profile without `writes` lets the key's own Tenable role decide what may be read and written.
`writes` only restricts, and every field is optional.

| Setting | Named writes | Raw writes |
| --- | --- | --- |
| No `writes` | All, after preview and exact confirmation | Allowed |
| `allowWrites: false` | None, previews included | Refused |
| `allowWrites: true` without `operations` | All | Allowed |
| `operations: [...]` | Only the listed operation IDs, previews included | Allowed unless `allowWrites` is `false` |
| `operations: []` | None | Allowed unless `allowWrites` is `false` |
| `TENABLE_AXI_READ_ONLY=true` | None | Refused |

Profile commands never write a `writes` setting for you.
A file that keeps the old default `{ "allowWrites": false, "operations": [] }` keeps refusing named writes and now refuses raw writes too.
Set `"operations": []` without `allowWrites` instead to refuse named writes and keep raw writes.

Secret values Tenable returns, such as fields named `password`, `token` or `secret_key` and `AccountKey=` or `sig=` parameters, are shown as `***redacted***` with one notice naming the setting.
Set `"showSecrets": true` in a file profile, or `TENABLE_AXI_SHOW_SECRETS=true` for an environment profile, to show them.
Private key blocks, JWTs, the keys this tool uses and credential-named fields in error text stay hidden either way, except in raw answers, which stream unchanged when secrets are shown.
The notice appears only when a value was hidden in the printed output because the switch is off.
Write previews always hide secrets, and the caller's own credential-named input stays hidden in echoed results.

## Hosted runs

A host such as artium-axi sets `TENABLE_AXI_HOSTED=1`, and setting `TENABLE_AXI_CREDENTIAL_REVISION` marks a hosted run too.
In a hosted run a profile without `writes` keeps named writes off, `allowWrites: true` without `operations` allows none, and environment profiles can neither write nor show secrets.
Without `showSecrets`, a hosted raw answer prints as Tenable sent it, `showSecrets: false` hides its secrets, and named output always hides them unless the setting is `true`.
Without `showSecrets`, named output and errors in a hosted run hide at least every value that version 0.1 hid, and a write refused with HTTP 403 leaves Tenable's own message out.
The rules of 0.1 and the current rules each search the original text, and everything either finds is hidden.
Hosted raw writes keep their existing rules, including the security administration path and body blocks.

## Selection and environment

`--config` overrides `TENABLE_AXI_CONFIG`.
Profile selection is `--profile`, then `TENABLE_AXI_PROFILE`, then a complete environment profile, then `defaultProfile`, then a sole configured profile.
Explicitly selected file profiles ignore environment profile fields.
Environment profiles require both `TENABLE_AXI_ACCESS_KEY` and `TENABLE_AXI_SECRET_KEY`.
If supplied, `TENABLE_AXI_ORIGIN` must equal `https://cloud.tenable.com` exactly.
Any of these three environment profile fields triggers validation when no named profile is selected; partial profiles fail instead of mixing credentials.
Environment profiles have no `writes` setting, so outside hosted runs the key's role decides, and `TENABLE_AXI_READ_ONLY` turns writes off.

The [README environment table](../README.md#configuration) lists all tool-read environment settings, including hook installation variables.
`TENABLE_AXI_READ_ONLY` accepts case-insensitive `1` or `true` to force read-only for named writes and `raw write`, which report `WRITES_DISABLED` when blocked by the override.
Unset, `0` or `false` leaves writes subject to the profile's `writes` restrictions and the [raw API rules](behavior.md#raw-api).
Empty or malformed values fail closed with `CONFIG_INVALID` for named and raw writes, and `TENABLE_AXI_SHOW_SECRETS` and `TENABLE_AXI_HOSTED` accept the same values.
`TENABLE_AXI_WRITE_LOG` selects a private named-write journal instead of the default state-directory `writes.log`.
`TENABLE_AXI_CREDENTIAL_REVISION` is set by a host such as artium-axi to `<credential-id>:<revision>`, where the revision is a positive integer; other values fail closed with `CONFIG_INVALID`.
Write previews then report `credential: {id, revision}` and the exact confirmation covers its SHA-256 instead of the raw ID.

## File security

Config files must be owned regular files without group/other write access; use `chmod 600 <config-path>` on Unix.
SecretRefs also accept `{"file":"/absolute/path"}` to a protected secret file with no group/other permission bits.
Windows uses protected DACLs; secret file references refuse UNC and device paths.
No secrets belong in arguments, chat or configuration JSON.
Only the exact commercial origin is supported; there is no login, credential minting or TLS bypass, and raw HTTP stays on that origin.
See [safety](safety.md) before configuring writes.
