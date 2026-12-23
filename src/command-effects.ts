import { catalogue, mutationOperations, transportBindings } from "./catalogue.js";

export type CommandEffect = "read" | "write" | "local";

// Commands without an operation of their own. Any command not listed here or
// derivable from its operation is labelled a write.
const UNBOUND: Readonly<Record<string, CommandEffect>> = {
  "raw get": "read", "raw write": "write", home: "read", doctor: "read",
  "card list": "read", "card show": "read", "tag list": "read", "tag properties": "read",
  "setup hooks": "local", "auth status": "local", "profile list": "local", "config path": "local", hook: "local",
};

export function commandEffect(command: string): CommandEffect {
  const entry = (catalogue as Readonly<Record<string, { operationId?: string }>>)[command];
  const operation = entry?.operationId;
  if (!operation) return UNBOUND[command] ?? "write";
  const mutation = Object.hasOwn(mutationOperations, operation) ? mutationOperations[operation] : undefined;
  if (mutation) return mutation.vendorRead ? "read" : "write";
  return transportBindings[operation]?.effect === "read" ? "read" : "write";
}

export function commandEffectsDocument(): string {
  return `${JSON.stringify({
    generatedBy: "scripts/generate-docs.ts",
    tool: "tenable-axi",
    effects: { read: "Reads Tenable data or starts an export with the read role", write: "Can change Tenable state", local: "Makes no Tenable request" },
    commands: Object.keys(catalogue).sort((a, b) => a.localeCompare(b, "en")).map((command) => ({ command, effect: commandEffect(command),
      ...(command.startsWith("export ") && command.endsWith(" start") ? { note: "Creates a tenant-side export job with the read role. Keeps preview, --execute and --confirm" } : {}),
      ...(command.endsWith(" download") ? { note: "Saves a redacted file on the local host" } : {}) })),
  }, null, 2)}\n`;
}
