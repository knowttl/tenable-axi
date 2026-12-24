import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decode } from "@toon-format/toon";
import { afterEach, expect, test, vi } from "vitest";
import { main } from "../src/cli.js";
import { credentialStore } from "../src/profiles.js";
import { credentialForms, plainForms, REDACTED, redactErrorText, redactSecretText, SecretRedactor } from "../src/redact.js";
import { constructTransport, TransportError } from "../src/transport-core.js";
import { fakeTransport, syntheticKeys, type Reply } from "./support/fake-tenable.js";
import { localFixture } from "./support/local-cli.js";

// A hosted run without a showSecrets setting prints no vendor value that 0.1 or 0.2.2 hid.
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

test("hides a value after the tool's own header in a URL fragment in a hosted answer", async () => {
  const text = `https://files.invalid/?sig=AAAA#accessKey=${syntheticKeys.accessKey}; secretKey=${syntheticKeys.secretKey}password=CANARYHEADER`;
  const result = await fixture().run(["asset", "list", "--fields", "id,custom_meta"], [assets(text)]);
  expect(result.data.assets[0].custom_meta).toBe(`https://files.invalid/?sig=${REDACTED}`);
});

test.each([
  ["-----BEGIN RSA\nPRIVATE KEY-----CANARY ?sig=token=\nBB-----END PRIVATE KEY----- end", "[REDACTED] end"],
  ["?sig=AAAA#X-ApiKeys: b\nCANARY", "?sig=[REDACTED]"],
])("hides what appears once line breaks become spaces in the hosted doctor error %j", async (message, shown) => {
  const result = await fixture().run(["doctor"], Array.from({ length: 12 }, () => ({ status: 400, body: { message } })));
  expect(result.stdout).toContain(shown);
  expect(result.stdout).not.toContain("CANARY");
});

test("keeps the key name after two of the tool's own keys that overlap, and hides every place of both", () => {
  const redactor = new SecretRedactor();
  redactor.addCredential("a-a-a");
  redactor.addCredential("a-a");
  const shown = redactor.finish(redactor.payload("a-a-a-access_token=CANARY x-a-a-a-a end")).value;
  expect(shown).not.toContain("CANARY");
  expect(shown).toMatch(/^\*\*\*redacted\*\*\*ccess_token=\*\*\*redacted\*\*\* x-\*\*\*redacted\*\*\* end$/);
});

test("hides a dotted run to its end when a JWT starts inside it", () => {
  expect(redactSecretText("eyJa.eyJb.--.CANARY end")).toBe(`${REDACTED} end`);
});

test("hides a value whose key name equals one of the caller's own secrets", () => {
  const redactor = new SecretRedactor();
  redactor.callerSecrets({ password: "AccountKey" });
  expect(redactor.finish(redactor.payload("AccountKey=CANARY end")).value).toBe(`${REDACTED}=${REDACTED} end`);
});

// 0.2.2 registered the header without its base64 form, and the text around it can need that form.
test("hides text whose pattern runs through the base64 form of the key header", () => {
  const pair = ["t-to", "o-t-o-t"] as const, encoded = base64(headerOf(pair));
  expect(tool(pair, true).output(`eyJhbGciOi.CANARY.${encoded} end`)).toBe(`${REDACTED} end`);
  expect(tool(pair).output(`${encoded}refresh_token=,X-ApiKeys: CANARY`)).not.toContain("CANARY");
});

test("prints no error text past the place where 0.1 cut it", () => {
  const own = { all: [], first: [] };
  expect(redactErrorText(`AccountKey=${"a".repeat(989)} CANARY`, own)).toBe("AccountKey=[REDACTED]");
  expect(redactErrorText(`AccountKey=${"a".repeat(980)} shown CANARY`, own)).toBe("AccountKey=[REDACTED] shown CA");
  expect(redactErrorText(`password=${"a".repeat(2000)} ${"b".repeat(2000)}`, own)).toBe(`[REDACTED] ${"b".repeat(989)}`);
});

// 0.1 and 0.2.2 as they were: each rule replaced text before the next one ran.
const PAIRS = [["synthetic?key/0001", "synthetic-secret-0002"], ["a-a-a", "a-a"], ["n-t-n-t-n", "t-n-t"], ["t-to", "o-t-o-t"]] as const;
const headerOf = ([accessKey, secretKey]: readonly [string, string]) => `accessKey=${accessKey}; secretKey=${secretKey}`;
const base64 = (text: string) => Buffer.from(text).toString("base64");
type Forms = (secret: string) => string[];
const replaceKeys = (text: string, pair: readonly [string, string], forms: Forms, marker: string, header: Forms = plainForms) => [...pair.flatMap(forms), ...header(headerOf(pair))]
  .sort((a, b) => b.length - a.length).reduce((result, form) => result.split(form).join(marker), text);
const PRIVATE_KEYS = /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z]+ )*PRIVATE KEY-----/g;
const ERROR_SECRETS = /(?:accessKey|secretKey|api[_-]?key|authorization|password|token)["']?\s*[=:]\s*["']?[^\s,;}"']+/gi;
const cutError = (text: string) => text.replace(/[\x00-\x1f\x7f]/g, " ").slice(0, 1000);
const SECOND_PATTERNS = [/(\bAccountKey=)[^;\s]+/gi, /([?&]sig=)[^&\s#]+/gi, /(\b(?:access_|id_|refresh_|auth_|bearer_)?token=)[^&\s#;]+/gi,
  /(\bAuthorization:[ \t]*Bearer[ \t]+)[^\s,;]+/gi, /(\bX-ApiKeys:[ \t]*)[^\r\n]+/gi];
const SECOND_JWT = /\beyJ[\w-]+\.[\w-]+\.[\w-]+/g;
const secondText = (text: string, marker: string) => SECOND_PATTERNS.reduce((result, pattern) => result.replace(pattern, `$1${marker}`),
  text.replace(PRIVATE_KEYS, REDACTED).replace(SECOND_JWT, REDACTED));
const VERSIONS = {
  "0.1": {
    // 0.1 had no showSecrets.
    shown: (text: string) => text,
    output: (text: string, pair: readonly [string, string]) => replaceKeys(text, pair, plainForms, REDACTED).replace(PRIVATE_KEYS, REDACTED)
      .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, REDACTED)
      .replace(/(\bAccountKey=)[^;\s]+/gi, `$1${REDACTED}`).replace(/([?&]sig=)[^&\s]+/gi, `$1${REDACTED}`),
    error: (text: string, pair: readonly [string, string]) => cutError(replaceKeys(text, pair, plainForms, "[REDACTED]").replace(ERROR_SECRETS, "[REDACTED]")),
  },
  "0.2.2": {
    output: (text: string, pair: readonly [string, string]) => secondText(replaceKeys(text, pair, credentialForms, REDACTED), REDACTED),
    shown: (text: string, pair: readonly [string, string]) => replaceKeys(text, pair, credentialForms, REDACTED).replace(PRIVATE_KEYS, REDACTED).replace(SECOND_JWT, REDACTED),
    error: (text: string, pair: readonly [string, string]) => cutError(secondText(replaceKeys(text, pair, credentialForms, "[REDACTED]", credentialForms), "[REDACTED]").replace(ERROR_SECRETS, "[REDACTED]")),
  },
};

// The registry and the error path as the tool sets them up.
function tool([accessKey, secretKey]: readonly [string, string], show = false) {
  const store = credentialStore({ home: "/nonexistent", env: { TENABLE_AXI_ACCESS_KEY: accessKey, TENABLE_AXI_SECRET_KEY: secretKey, ...show ? { TENABLE_AXI_SHOW_SECRETS: "true" } : { TENABLE_AXI_HOSTED: "1" } } });
  const keys = store.credentials(store.select(store.load().config));
  if (store.redactor.showSecrets !== show) throw new Error("The secrets switch must follow the test");
  return {
    output: (text: string) => store.redactor.finish(store.redactor.payload(text) as string).value,
    async error(message: string): Promise<string> {
      const transport = constructTransport({ keys }, { bindings: {}, fetch: async () => new Response(JSON.stringify({ message }), { status: 400 }) });
      try { await transport.request("raw-get", { raw: { method: "GET", path: "/example" } }); }
      catch (error) { if (error instanceof TransportError) return error.message; throw error; }
      throw new Error("The request must fail");
    },
  };
}

function mulberry32(seed: number) {
  return () => {
    seed = seed + 0x6d2b79f5 | 0;
    let mixed = Math.imul(seed ^ seed >>> 15, 1 | seed);
    mixed = mixed + Math.imul(mixed ^ mixed >>> 7, 61 | mixed) ^ mixed;
    return ((mixed ^ mixed >>> 14) >>> 0) / 4294967296;
  };
}
const NAMES = ["password", "access_token", "Token", "accessKey", "api_key", "Authorization", "AccountKey", "sig", "X-ApiKeys", "note"];
const SEPARATORS = ["=", ":", ": ", " = ", "\": \"", "='", "=\n", ":\n"];
const PARTS = ["?sig=", "&SIG=", "AccountKey=", "Authorization: Bearer ", "X-ApiKeys: ", "https://files.invalid/x?a=1&sig=", "#password=", "#", "&", ";", ",", " ", "\n", "/", "\"", "'", "}", "{\"token\":\"",
  "-----BEGIN PRIVATE KEY-----", "-----BEGIN RSA\nPRIVATE KEY-----", "-----END PRIVATE KEY-----", "eyJa.b.", "eyJa.eyJb.", "eyJa.", ".", ".--", REDACTED, "[REDACTED]", "AAAA", "x".repeat(985)];

test.each(Object.entries(VERSIONS))("hides every generated value that %s hid, in output, in errors and in errors inside results", async (version, before) => {
  const next = mulberry32(20261224), pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
  const tools = PAIRS.map((pair) => tool(pair)), showing = PAIRS.map((pair) => tool(pair, true));
  const hidden = { output: 0, shown: 0, error: 0, errorInResult: 0 };
  for (let round = 0; round < 3_000; round++) {
    const index = round % PAIRS.length, pair = PAIRS[index]!, own = [...pair, headerOf(pair), encodeURIComponent(headerOf(pair)), base64(headerOf(pair)), pair[0] + pair[0].slice(1)];
    const canaries: string[] = [];
    const canary = () => { canaries.push(`CANARY${round}x${canaries.length}x`); return canaries.at(-1)!; };
    let text = "";
    for (let size = 2 + Math.floor(next() * 9); size > 0; size--) {
      const kind = next();
      text += kind < 0.25 ? pick(NAMES) + pick(SEPARATORS) + canary() : kind < 0.45 ? canary() : kind < 0.6 ? pick(own) : pick(PARTS);
    }
    if (next() < 0.2) text = JSON.stringify({ [pick(NAMES)]: text });
    const wasError = before.error(text, pair), error = await tools[index]!.error(text);
    const paths = { output: [before.output(text, pair), tools[index]!.output(text)],
      shown: [before.shown(text, pair), showing[index]!.output(text)], error: [wasError, error],
      errorInResult: [before.output(wasError, pair), tools[index]!.output(error)] } as const;
    for (const path of ["output", "shown", "error", "errorInResult"] as const) {
      // Only 0.1 sets where an error is cut, so text 0.2.2 cut off was not hidden.
      if (version === "0.2.2" && path.startsWith("error") && wasError.length === 1000) continue;
      const [was, now] = paths[path];
      for (const value of canaries) {
        if (was.includes(value)) continue;
        hidden[path]++;
        expect(now, `${path} ${JSON.stringify(text)}`).not.toContain(value);
      }
    }
  }
  expect(Math.min(hidden.output, hidden.error, hidden.errorInResult)).toBeGreaterThan(400);
  expect(hidden.shown).toBeGreaterThan(version === "0.1" ? -1 : 20);
}, 30_000);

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
