import { AxiError } from "axi-sdk-js";
import { closeSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { catalogue } from "./catalogue.js";
import type { TransportFactory } from "./exposure.js";
import { bodyFile } from "./inventory-export.js";
import type { credentialStore } from "./profiles.js";
import { parseExact, SHOW_SECRETS_HINT, type SecretRedactor } from "./redact.js";
import { createTransport, TransportError, wasNotSent, type Transport } from "./transport.js";
import { securityPayload } from "./writes-core.js";

const accessControlRoute = /(?:^|\/)(?:users?|(?:access-)?groups?|roles?|permissions?|access-control|credentials?|share|(?:[a-z0-9._~]+-)*keys?|apikeys?)(?:\/|$)/i;
const apiPath = z.string()
  .regex(/^\/[A-Za-z0-9._~/-]+$/)
  .refine((path) => !/(?:^|\/)\.{1,2}(?:\/|$)|\/\//.test(path));
// Every route rule sees the same normalized segments: no empty segment from a
// trailing slash, nothing after a dot, lower case, and numeric IDs without
// leading zeros.
const segments = (path: string) => path.split("/").filter(Boolean)
  .map((segment) => segment.split(".")[0]!.toLowerCase().replace(/^0+(?=\d+$)/, ""));
// Routes that create or show API keys. The tool's own keys are never shown or replaced.
function keyRoute(path: string): "own" | "user" | "vendor" | undefined {
  const [first, second, third] = segments(path);
  if (first === "session" && second === "keys") return "own";
  if (first === "users" && second && third === "keys") return ["me", "current"].includes(second) ? "own" : "user";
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

const BOM = [0xef, 0xbb, 0xbf];
const WHITE_SPACE = [0x20, 0x09, 0x0a, 0x0d];

// Standard output never shows the tool's own keys, even split over two chunks.
// While secrets are hidden, an answer that opens a JSON object or array, after
// an optional byte order mark, is collected and has its secret fields hidden
// like any other answer, with the notice on standard error so the JSON stays
// parseable. Each JSON line of NDJSON is hidden the same way, and the text
// between them gets the text rules. Any other answer streams.
function screen(output: Output, notice: (line: string) => void, redactor: SecretRedactor, hide: boolean) {
  const chunks: Uint8Array[] = [];
  const scrub = redactor.stream();
  let size = 0, seen = 0, lead = 0, mode: "undecided" | "collect" | "pass" | "withheld" = hide ? "undecided" : "pass", type: string | null = null, signal!: AbortSignal;
  const flush = async (bytes: Uint8Array[]) => {
    for (const chunk of bytes) {
      const clean = scrub.push(chunk);
      if (clean.byteLength) await output(clean, type, signal);
    }
  };
  const hideText = (text: string) => {
    const { value, hidden } = redactor.finish(redactor.payload(text) as string);
    return { text: value, hidden };
  };
  const hideJson = (text: string) => {
    const parsed = parseExact(text);
    const { value, hidden } = redactor.finish(redactor.payload(parsed));
    // Unchanged values keep their exact text.
    return { text: JSON.stringify(value) === JSON.stringify(parsed) ? text : JSON.stringify(value), hidden };
  };
  const hideLines = (text: string) => {
    const parts: { text: string; hidden: boolean }[] = [];
    let other: string[] = [];
    const closeOther = () => { if (other.length) parts.push(hideText(other.join("\n"))); other = []; };
    for (const line of text.split("\n")) {
      const body = line.replace(/\r$/, "");
      let done: { text: string; hidden: boolean } | undefined;
      if (/^\s*[[{]/.test(body)) try { done = hideJson(body); } catch { /* not a JSON line */ }
      if (!done) { other.push(line); continue; }
      closeOther();
      parts.push({ text: done.text + line.slice(body.length), hidden: done.hidden });
    }
    closeOther();
    return { text: parts.map((part) => part.text).join("\n"), hidden: parts.some((part) => part.hidden) };
  };
  return {
    rawOutput: async (contentType: string | null, abort: AbortSignal) => {
      type = contentType;
      signal = abort;
      await output(new Uint8Array(), type, signal);
      return async (chunk: Uint8Array) => {
        if (mode === "pass") return flush([chunk]);
        if (mode === "withheld") return;
        chunks.push(chunk);
        size += chunk.byteLength;
        if (mode === "undecided") {
          // Only the new chunk is examined, so the decision stays linear.
          for (let index = 0; index < chunk.byteLength && mode === "undecided"; index++, seen++) {
            const byte = chunk[index]!;
            if (seen === lead && lead < BOM.length && byte === BOM[lead]) { lead++; continue; }
            if (!WHITE_SPACE.includes(byte)) mode = byte === 0x7b || byte === 0x5b ? "collect" : "pass";
          }
          if (mode === "pass" || mode === "undecided" && size > PARSE_LIMIT) { mode = "pass"; return flush(chunks.splice(0)); }
        }
        if (size > PARSE_LIMIT) { mode = "withheld"; chunks.length = 0; }
      };
    },
    rawEnd: async () => {
      if (mode === "withheld") return;
      if (mode !== "collect") {
        await flush(chunks.splice(0));
        const rest = scrub.end();
        if (rest.byteLength) await output(rest, type, signal);
        return;
      }
      const bytes = Buffer.concat(chunks);
      const bom = BOM.every((byte, index) => bytes[index] === byte) ? "\ufeff" : "";
      let text: string;
      try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes).slice(bom.length); } catch { return flush([bytes]).then(async () => {
        const rest = scrub.end();
        if (rest.byteLength) await output(rest, type, signal);
      }); }
      let result: { text: string; hidden: boolean };
      try { result = hideJson(text); } catch { result = hideLines(text); }
      await output(result.text === text ? bytes : Buffer.from(bom + result.text), type, signal);
      if (result.hidden) notice(SHOW_SECRETS_HINT);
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
  if (!own.some((value) => typeof value === "string" || typeof value === "number")
    || own.some((value) => segments(`/${String(value)}`)[0] === id)) throw ownKeys();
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
  // The path as written counts too, because the segments drop what stands after a dot.
  const hosted = store.hosted(), administration = [path, `/${segments(path).join("/")}`].some((route) => accessControlRoute.test(route));
  if (hosted && administration) usage(accessControlUsage);
  const keys = keyRoute(path);
  if (keys === "own") throw ownKeys();
  const params = new URLSearchParams(get("query") ?? "");
  const query = Object.fromEntries([...new Set(params.keys())].map((key) => [key, params.getAll(key)]));
  if (argv[1] === "get") {
    const profile = store.select(store.load(get("config")).config, get("profile"));
    const access = store.access(profile), out = get("out");
    // A hosted run without the setting prints the answer as it always did, except for the tool's own keys.
    const hide = hosted ? profile.showSecrets === false : !access.showSecrets;
    // An answer that is a secret as a whole needs showSecrets unless it goes only to a new private file.
    if (!access.showSecrets && !out && keys !== undefined) throw hiddenSecrets();
    const transport = factory({ keys: store.credentials(profile), origin: profile.origin });
    if (keys === "user") await refuseOwnUser(transport, path);
    let fd: number | undefined;
    let completed = false;
    // The tool's own keys never show, in hosted runs too.
    const screened = !out ? screen(output, notice, store.redactor, hide) : undefined;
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
  const transport = factory({ keys: store.credentials(profile), origin: profile.origin, withholdRefusal: access.withholdRefusal });
  if (keys === "user") await refuseOwnUser(transport, path);
  const hide = hosted ? profile.showSecrets === false : !access.showSecrets;
  // Outside hosted runs the caller's own input secrets never show in the printed answer.
  if (!hosted) store.redactor.callerSecrets(body);
  const screened = screen(output, notice, store.redactor, hide);
  try {
    const response = await transport.request("raw-write", { raw: { method, path }, query, body, ...screened });
    if (screened.withheld()) throw withheld(`Tenable accepted the write with HTTP ${response.status}, but its answer is over ${PARSE_LIMIT / 1024 / 1024} MiB, too large to search for secrets, and was not printed`);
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
