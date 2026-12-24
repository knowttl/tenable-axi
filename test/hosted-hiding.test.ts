import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decode } from "@toon-format/toon";
import { afterEach, expect, test, vi } from "vitest";
import { main } from "../src/cli.js";
import { plainForms, REDACTED, redactErrorText, redactSecretText, SecretRedactor } from "../src/redact.js";
import { fakeTransport, syntheticKeys, type Reply } from "./support/fake-tenable.js";
import { localFixture } from "./support/local-cli.js";

// A hosted run without a showSecrets setting prints no vendor value that 0.1 hid.
const locals: ReturnType<typeof localFixture>[] = [];
afterEach(() => { for (const local of locals.splice(0)) local.cleanup(); vi.unstubAllGlobals(); });

function fixture(profile: Record<string, unknown> = {}, env: Record<string, string> = { TENABLE_AXI_HOSTED: "1" }) {
  const local = localFixture();
  locals.push(local);
  Object.assign(local.env, { TENABLE_AXI_ACCESS_KEY: syntheticKeys.accessKey, TENABLE_AXI_SECRET_KEY: syntheticKeys.secretKey }, env);
  local.config({ example: { writes: { allowWrites: true, operations: ["tags-create-tag-category"] }, ...profile } });
  return { journal: join(local.home, "state/tenable-axi/writes.log"), async run(args: string[], replies: Reply[]) {
    vi.stubGlobal("fetch", fakeTransport([...replies], {}).fetch);
    let stdout = "";
    const previous = process.exitCode;
    try {
      await main([...args, "--profile", "example"], { credentials: { home: local.home, env: local.env }, stdout: { write: (chunk) => { stdout += chunk; } } });
      return { stdout, data: decode(stdout) as Record<string, any> };
    } finally { process.exitCode = previous; }
  } };
}
const assets = (meta: string) => ({ body: { data: [{ id: "asset-1", name: "Example device", asset_class: "DEVICE", aes: 913, extra_properties: { custom_meta: meta } }],
  pagination: { offset: 0, limit: 1, total: 2 } } });

test("hides a URL fragment after a signature in a hosted answer", async () => {
  const result = await fixture().run(["asset", "list", "--fields", "id,custom_meta"], [assets("https://files.invalid/x?sig=AAAA#password=CANARYFRAGMENT")]);
  expect(result.data.assets[0].custom_meta).toBe(`https://files.invalid/x?sig=${REDACTED}`);
});

test.each([
  ["storage AccountKey=AAAA,password: CANARYERRPASSWORD", "storage AccountKey=[REDACTED]"],
  ["?sig=AAAA/access_token: CANARYERRTOKEN", "?sig=[REDACTED]"],
  ["Authorization: Bearer password: CANARY end", "[REDACTED] [REDACTED] end"],
  ["eyJa.b.password=CANARY end", "[REDACTED] end"],
])("hides the value of a key name that another pattern covers in the hosted error %s", async (message, shown) => {
  const result = await fixture().run(["asset", "list"], [{ status: 400, body: { message } }]);
  expect(result.data.error.message).toBe(shown);
});

test("hides a private key with a line break in its header in the error of a partial hosted result", async () => {
  const message = "?sig=-----BEGIN RSA\nPRIVATE KEY-----CANARY-----END RSA PRIVATE KEY----- end";
  const result = await fixture().run(["asset", "list", "--all"], [assets("ordinary"), { status: 400, body: { message } }]);
  expect(result.data.count).toBe(1);
  expect(result.data.error.message).toBe("?sig=[REDACTED] end");
});

test("hides a dotted run to its end when a JWT starts inside it", () => {
  expect(redactSecretText("eyJa.eyJb.--.CANARY end")).toBe(`${REDACTED} end`);
});

test("hides a value whose key name equals one of the caller's own secrets", () => {
  const redactor = new SecretRedactor();
  redactor.callerSecrets({ password: "AccountKey" });
  expect(redactor.finish(redactor.payload("AccountKey=CANARY end")).value).toBe(`${REDACTED}=${REDACTED} end`);
});

test("prints no error text past the place where 0.1 cut it", () => {
  const own = { all: [], first: [] };
  expect(redactErrorText(`AccountKey=${"a".repeat(989)} CANARY`, own)).toBe("AccountKey=[REDACTED]");
  expect(redactErrorText(`AccountKey=${"a".repeat(980)} shown CANARY`, own)).toBe("AccountKey=[REDACTED] shown CA");
  expect(redactErrorText(`password=${"a".repeat(2000)} ${"b".repeat(2000)}`, own)).toBe(`[REDACTED] ${"b".repeat(989)}`);
});

// 0.1 as it was: each rule replaced text before the next one ran.
const key = "synthetic?key/0001";
const replaceKey = (text: string, marker: string) => plainForms(key).sort((a, b) => b.length - a.length).reduce((result, form) => result.split(form).join(marker), text);
const firstOutput = (text: string) => replaceKey(text, REDACTED)
  .replace(/-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z]+ )*PRIVATE KEY-----/g, REDACTED)
  .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, REDACTED)
  .replace(/(\bAccountKey=)[^;\s]+/gi, `$1${REDACTED}`).replace(/([?&]sig=)[^&\s]+/gi, `$1${REDACTED}`);
const firstError = (text: string) => replaceKey(text, "[REDACTED]")
  .replace(/(?:accessKey|secretKey|api[_-]?key|authorization|password|token)["']?\s*[=:]\s*["']?[^\s,;}"']+/gi, "[REDACTED]")
  .replace(/[\x00-\x1f\x7f]/g, " ").slice(0, 1000);

function mulberry32(seed: number) {
  return () => {
    seed = seed + 0x6d2b79f5 | 0;
    let mixed = Math.imul(seed ^ seed >>> 15, 1 | seed);
    mixed = mixed + Math.imul(mixed ^ mixed >>> 7, 61 | mixed) ^ mixed;
    return ((mixed ^ mixed >>> 14) >>> 0) / 4294967296;
  };
}
const NAMES = ["password", "access_token", "Token", "accessKey", "api_key", "Authorization", "AccountKey", "sig", "note"];
const SEPARATORS = ["=", ":", ": ", " = ", "\": \"", "='", "=\n"];
const PARTS = ["?sig=", "&SIG=", "AccountKey=", "Authorization: Bearer ", "X-ApiKeys: ", "https://files.invalid/x?a=1&sig=", "#password=", "#", "&", ";", ",", " ", "\n", "/", "\"", "'", "}", "{\"token\":\"",
  "-----BEGIN PRIVATE KEY-----", "-----BEGIN RSA\nPRIVATE KEY-----", "-----END PRIVATE KEY-----", "eyJa.b.", "eyJa.eyJb.", ".--", REDACTED, "[REDACTED]", "AAAA", key, encodeURIComponent(key), "x".repeat(985)];

test("hides every generated value that the rules of 0.1 hid, in output, in errors and in errors inside results", () => {
  const next = mulberry32(20261224), pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
  const redactor = new SecretRedactor();
  redactor.addCredential(key);
  const own = { all: plainForms(key), first: plainForms(key) };
  const output = (text: string) => redactor.finish(redactor.payload(text) as string).value;
  const error = (text: string) => redactErrorText(text, own);
  const paths = [[firstOutput, output], [firstError, error], [(text: string) => firstOutput(firstError(text)), (text: string) => output(error(text))]] as const;
  let hidden = 0;
  for (let round = 0; round < 6_000; round++) {
    const canaries: string[] = [];
    const canary = () => { canaries.push(`CANARY${round}x${canaries.length}x`); return canaries.at(-1)!; };
    let text = "";
    for (let size = 2 + Math.floor(next() * 9); size > 0; size--) {
      const kind = next();
      text += kind < 0.25 ? pick(NAMES) + pick(SEPARATORS) + canary() : kind < 0.45 ? canary() : pick(PARTS);
    }
    if (next() < 0.2) text = JSON.stringify({ [pick(NAMES)]: text });
    for (const [first, current] of paths) {
      const before = first(text), after = current(text);
      for (const value of canaries) {
        if (before.includes(value)) continue;
        hidden++;
        expect(after, JSON.stringify(text)).not.toContain(value);
      }
    }
  }
  expect(hidden).toBeGreaterThan(5_000);
});

const empty = { body: { categories: [], pagination: { total: 0, limit: 100, offset: 0 } } };
const create = ["tag", "category", "create", "--name", "Region"];
const raw = ["raw", "write", "--method", "POST", "--path", "/api/v1/example"];
async function refuse(kind: string, f: ReturnType<typeof fixture>, status: number) {
  const refusal = { status, body: { message: "synthetic vendor reason" } };
  if (kind === "raw") return f.run(raw, [refusal]);
  const preview = await f.run(create, [empty]);
  const result = await f.run([...create, "--execute", "--confirm", preview.data.preview.confirm], [empty, empty, refusal]);
  const journal = readFileSync(f.journal, "utf8");
  expect(journal).toContain('"result":"FAILED"');
  expect(journal).not.toContain("synthetic vendor reason");
  return result;
}
const refused = (status: number, reason: string) => `Tenable refused the write with HTTP ${status} and nothing was changed: ${reason}`;

test.each(["raw", "named"])("a hosted %s write refused with 403 leaves Tenable's message out without a showSecrets setting", async (kind) => {
  const result = await refuse(kind, fixture(), 403);
  expect(result.data.error).toMatchObject({ code: "PERMISSION_DENIED", message: refused(403, "not licensed or not permitted for this key") });
  expect(result.stdout).not.toContain("synthetic vendor reason");
});

test.each([
  ["raw", 401, {}, { TENABLE_AXI_HOSTED: "1" }], ["named", 401, {}, { TENABLE_AXI_HOSTED: "1" }],
  ["raw", 403, { showSecrets: false }, { TENABLE_AXI_HOSTED: "1" }], ["named", 403, { showSecrets: true }, { TENABLE_AXI_HOSTED: "1" }],
  ["raw", 403, {}, {}], ["named", 403, {}, {}],
])("a %s write refused with %i keeps Tenable's message with profile %j and environment %j", async (kind, status, profile, env) => {
  const result = await refuse(kind, fixture(profile, env as unknown as Record<string, string>), status);
  expect(result.data.error.message).toBe(refused(status, "synthetic vendor reason"));
});
