import { AxiError } from "axi-sdk-js";
import { closeSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { catalogue } from "./catalogue.js";
import type { TransportFactory } from "./exposure.js";
import { bodyFile } from "./inventory-export.js";
import type { credentialStore } from "./profiles.js";
import { SHOW_SECRETS_HINT, type SecretRedactor } from "./redact.js";
import { createTransport, TransportError, wasNotSent, type Transport } from "./transport.js";
import { securityPayload } from "./writes-core.js";

const accessControlRoute = /(?:^|\/)(?:users?|(?:access-)?groups?|roles?|permissions?|access-control|credentials?|share|(?:[a-z0-9._~]+-)*keys?|apikeys?)(?:\/|$)/i;
const apiPath = z.string()
  .regex(/^\/[A-Za-z0-9._~/-]+$/)
  .refine((path) => !/(?:^|\/)\.{1,2}(?:\/|$)|\/\//.test(path));
// A suffix after a dot never avoids a route match.
const segments = (path: string) => path.split("/").slice(1).map((segment) => segment.split(".")[0]!.toLowerCase());
// Routes that create or show API keys. The tool's own keys are never shown or replaced.
function keyRoute(path: string): "own" | "user" | "vendor" | undefined {
  const [first, second, third, fourth] = segments(path);
  if (first === "session" && second === "keys") return "own";
  if (first === "users" && second && third === "keys" && fourth === undefined) return ["me", "current"].includes(second) ? "own" : "user";
  if (first === "scanners" && second && third === "key") return "vendor";
  if (first === "sensors" && second && third === "linking-key") return "vendor";
  return undefined;
}
const ownKeys = () => new AxiError("Refusing a route that creates or shows the API keys this tool uses", "OPERATION_BLOCKED",
  ["Manage the configured keys in Tenable directly. No request was sent"]);
const hiddenSecrets = () => new AxiError("Refusing a route that returns secrets while secrets are hidden", "OPERATION_BLOCKED", [SHOW_SECRETS_HINT]);

type Output = (chunk: Uint8Array, contentType: string | null, signal: AbortSignal) => void | Promise<void>;
// Larger JSON answers are not parsed to search them for secret fields.
const PARSE_LIMIT = 20 * 1024 * 1024;

// While secrets are hidden, an answer for standard output that opens a JSON
// object or array is collected and has its secret fields hidden like any other
// answer, with the notice on standard error so the JSON stays parseable. Any
// other answer streams unchanged and is not searched for secret fields.
function screen(output: Output, notice: (line: string) => void, redactor: SecretRedactor) {
  const chunks: Uint8Array[] = [];
  let size = 0, mode: "undecided" | "collect" | "pass" | "withheld" = "undecided", type: string | null = null, signal!: AbortSignal;
  const flush = async (bytes: Uint8Array[]) => {
    for (const chunk of bytes) if (chunk.byteLength) await output(chunk, type, signal);
  };
  return {
    rawOutput: async (contentType: string | null, abort: AbortSignal) => {
      type = contentType;
      signal = abort;
      await output(new Uint8Array(), type, signal);
      return async (chunk: Uint8Array) => {
        if (mode === "pass") return output(chunk, type, signal);
        if (mode === "withheld") return;
        chunks.push(chunk);
        size += chunk.byteLength;
        if (mode === "undecided") {
          const first = Buffer.concat(chunks).find((byte) => ![0x20, 0x09, 0x0a, 0x0d].includes(byte));
          if (first !== undefined) mode = first === 0x7b || first === 0x5b ? "collect" : "pass";
          if (mode !== "collect" && (mode === "pass" || size > PARSE_LIMIT)) { mode = "pass"; return flush(chunks.splice(0)); }
        }
        if (size > PARSE_LIMIT) { mode = "withheld"; chunks.length = 0; }
      };
    },
    rawEnd: async () => {
      if (mode === "pass" || mode === "withheld") return;
      const bytes = Buffer.concat(chunks);
      let parsed: unknown;
      try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { return flush([bytes]); }
      const { value, hidden } = redactor.finish(redactor.payload(parsed));
      // Unchanged answers keep their exact bytes.
      await flush([JSON.stringify(value) === JSON.stringify(parsed) ? bytes : Buffer.from(JSON.stringify(value))]);
      if (hidden) notice(SHOW_SECRETS_HINT);
    },
    withheld: () => mode === "withheld",
  };
}

// Another user's keys follow showSecrets. The selected key's own user is read
// from the session first, and any doubt refuses.
async function refuseOwnUser(transport: Transport, path: string): Promise<void> {
  const id = segments(path)[1];
  let session: unknown;
  try {
    const response = await transport.request("raw-get", { raw: { method: "GET", path: "/session" } });
    session = JSON.parse(Buffer.from(response.body as Uint8Array).toString("utf8"));
  } catch { throw ownKeys(); }
  const own = session && typeof session === "object" ? [(session as Record<string, unknown>).id, (session as Record<string, unknown>).uuid] : [];
  if (!own.some((value) => typeof value === "string" || typeof value === "number") || own.some((value) => String(value).toLowerCase() === id)) throw ownKeys();
}
const writeMethod = z.enum(["POST", "PUT", "PATCH", "DELETE"]);

export async function rawCommand(argv: string[], store: ReturnType<typeof credentialStore>,
  factory: TransportFactory = createTransport,
  output: Output = () => {}, notice: (line: string) => void = () => {}): Promise<Record<string, unknown>> {
  const name = argv.slice(0, 2).join(" ");
  const entry = catalogue[name as keyof typeof catalogue];
  const usage = (message: string): never => { throw new AxiError(message, "VALIDATION_ERROR", [entry
    ? `Valid flags for ${name}: ${Object.keys(entry.flags).map((flag) => `--${flag}`).join(", ")}`
    : "Valid commands: raw get, raw write"]); };
  if (!entry) usage("Unknown raw command");
  const flags = new Map<string, string>();
  for (let index = 2; index < argv.length; index++) {
    const flag = argv[index]!;
    if (!flag.startsWith("--") || !Object.hasOwn(entry!.flags, flag.slice(2)) || flags.has(flag)) usage(`Unknown argument, flag, or duplicate flag: ${flag}`);
    const value = flag === "--help" ? "true" : argv[++index];
    if (!value || value.startsWith("--")) usage(`Missing value for ${flag}`);
    flags.set(flag, value!);
  }
  const get = (key: string) => flags.get(`--${key}`);
  if (get("help")) return { command: name, ...entry };
  const path = apiPath.safeParse(get("path")).data ?? usage("--path must be an absolute Tenable API path of letters, digits, dots, dashes, underscores, tildes and slashes, without dot segments");
  // Hosted runs keep the security administration blocks they always had.
  const hosted = store.hosted(), administration = accessControlRoute.test(`/${segments(path).join("/")}`);
  if (hosted && administration) usage(accessControlUsage);
  const keys = keyRoute(path);
  if (keys === "own") throw ownKeys();
  const params = new URLSearchParams(get("query") ?? "");
  const query = Object.fromEntries([...new Set(params.keys())].map((key) => [key, params.getAll(key)]));
  if (argv[1] === "get") {
    const profile = store.select(store.load(get("config")).config, get("profile"));
    const access = store.access(profile), out = get("out");
    // An answer that is a secret as a whole needs showSecrets unless it goes only to a new private file.
    if (!access.showSecrets && !out && keys !== undefined) throw hiddenSecrets();
    const transport = factory({ keys: store.credentials(profile), origin: profile.origin });
    if (keys === "user") await refuseOwnUser(transport, path);
    let fd: number | undefined;
    let completed = false;
    const screened = !out && !access.showSecrets ? screen(output, notice, store.redactor) : undefined;
    try {
      const response = await transport.request("raw-get", { raw: { method: "GET", path }, query, ...screened ?? { rawOutput: async (contentType, signal) => {
        if (out) fd = openSync(out, "wx", 0o600);
        if (!out) await output(new Uint8Array(), contentType, signal);
        return (chunk) => { if (fd !== undefined) writeFileSync(fd, chunk); else return output(chunk, contentType, signal); };
      } } });
      completed = true;
      if (screened?.withheld()) throw withheld(`The answer is over ${PARSE_LIMIT / 1024 / 1024} MiB, too large to search for secrets, and was not printed`, true);
      return out ? { status: response.status, contentType: response.contentType, output: out } : {};
    } finally {
      if (fd !== undefined) { closeSync(fd); if (!completed) unlinkSync(out!); }
    }
  }
  const method = writeMethod.safeParse(get("method")).data ?? usage("--method must be POST, PUT, PATCH or DELETE");
  let body: unknown;
  if (get("body-file")) {
    try { body = bodyFile(get("body-file")!); } catch { usage("Cannot read --body-file as JSON within the 1 MiB limit"); }
  }
  if (hosted && securityPayload(body)) usage("Security administration payloads such as acl, permissions, roles, credentials or api_keys are blocked");
  if (store.readOnly()) throw new AxiError("Writes are disabled by TENABLE_AXI_READ_ONLY", "WRITES_DISABLED", ["raw get still reads while the operator keeps TENABLE_AXI_READ_ONLY set"]);
  const profile = store.select(store.load(get("config")).config, get("profile"));
  const access = store.access(profile);
  if (hosted && profile.source === "env-profile") throw new AxiError("Environment profiles cannot send writes", "WRITES_DISABLED", ["Select a file profile with --profile; run tenable-axi config path"]);
  if (!access.rawWrites) throw new AxiError("Writes are disabled by writes.allowWrites: false in the selected profile", "WRITES_DISABLED", ["Remove writes.allowWrites: false from the profile to let the key's Tenable role decide. No request was sent"]);
  if (keys !== undefined && !access.showSecrets) throw hiddenSecrets();
  const transport = factory({ keys: store.credentials(profile), origin: profile.origin });
  if (keys === "user") await refuseOwnUser(transport, path);
  const screened = access.showSecrets ? undefined : screen(output, notice, store.redactor);
  try {
    const response = await transport.request("raw-write", { raw: { method, path }, query, body, ...screened ?? {
      rawOutput: async (contentType, signal) => {
        await output(new Uint8Array(), contentType, signal);
        return (chunk) => output(chunk, contentType, signal);
      } } });
    if (screened?.withheld()) throw withheld(`Tenable accepted the write with HTTP ${response.status}, but its answer is over ${PARSE_LIMIT / 1024 / 1024} MiB, too large to search for secrets, and was not printed`);
  } catch (error) {
    if (!wasNotSent(error)) throw error;
    const { error: details, help } = error as TransportError;
    throw new TransportError({ ...details, message: `${details.message}. The write was not sent and nothing was changed` }, help);
  }
  return {};
}

const withheld = (message: string, read = false) => new AxiError(message, "BYTE_BUDGET_EXCEEDED",
  [...read ? ["Repeat with --out <new-file> to save the exact bytes to a new private file"] : [], SHOW_SECRETS_HINT]);

const accessControlUsage = "--path must be an absolute Tenable API path of letters, digits, dots, dashes, underscores, tildes and slashes, without dot segments or access-control routes";
