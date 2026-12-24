import { decode } from "@toon-format/toon";
import { afterEach, expect, test, vi } from "vitest";
import { main } from "../src/cli.js";
import { REDACTED, SecretRedactor, SHOW_SECRETS_HINT } from "../src/redact.js";
import { fakeTransport, syntheticKeys, type Reply } from "./support/fake-tenable.js";
import { localFixture } from "./support/local-cli.js";

// Secret values Tenable returns are hidden unless the profile turns showSecrets
// on. The tool's own keys, private key blocks and JWTs stay hidden either way.
const locals: ReturnType<typeof localFixture>[] = [];
afterEach(() => { for (const local of locals.splice(0)) local.cleanup(); vi.unstubAllGlobals(); });

const asset = { id: "asset-1", name: "Example device", asset_class: "DEVICE", aes: 913 };
const page = (meta: unknown) => ({ data: [{ ...asset, extra_properties: { custom_meta: meta } }], pagination: { offset: 0, limit: 1000, total: 1 } });
const everyType = { password: "synthetic-vendor-password", token: 12345, secret: true, access_key: { nested: "synthetic-nested" },
  client_secret: ["synthetic-a", "synthetic-b"], authorization: "", private_key: null, note: "ordinary" };

function fixture(profile?: Record<string, unknown>, env: Record<string, string> = {}) {
  const local = localFixture();
  locals.push(local);
  Object.assign(local.env, { TENABLE_AXI_ACCESS_KEY: syntheticKeys.accessKey, TENABLE_AXI_SECRET_KEY: syntheticKeys.secretKey }, env);
  if (profile) local.config({ example: profile });
  return { ...local, async run(args: string[], replies: (Reply | "disconnect")[] = []) {
    const upstream = fakeTransport([...replies], {});
    vi.stubGlobal("fetch", upstream.fetch);
    let stdout = "";
    const previous = process.exitCode;
    process.exitCode = 0;
    try {
      await main([...args, ...(profile ? ["--profile", "example"] : [])], { credentials: { home: local.home, env: local.env },
        stdout: { write: (chunk) => { stdout += chunk; } } });
      return { code: process.exitCode, stdout, data: decode(stdout) as Record<string, any>, requests: upstream.requests };
    } finally { process.exitCode = previous; }
  } };
}
const assets = (f: ReturnType<typeof fixture>, meta: unknown = everyType) => f.run(["asset", "list", "--fields", "id,custom_meta"], [{ body: page(meta) }]);
const notices = (help: unknown) => (Array.isArray(help) ? help : []).filter((line) => line === SHOW_SECRETS_HINT).length;

test("hides every value type under a secret field in a schemaless answer, with one notice", async () => {
  const result = await assets(fixture({}));
  expect(result.code).toBe(0);
  expect(result.data.assets[0].custom_meta).toEqual({ password: REDACTED, token: REDACTED, secret: REDACTED, access_key: REDACTED,
    client_secret: REDACTED, authorization: "", private_key: null, note: "ordinary" });
  expect(notices(result.data.help)).toBe(1);
  expect(result.stdout).not.toContain("synthetic-vendor-password");
});

test("adds no notice when nothing was hidden", async () => {
  const result = await assets(fixture({}), { note: "ordinary", authorization: "", password: null });
  expect(result.data.assets[0].custom_meta).toEqual({ note: "ordinary", authorization: "", password: null });
  expect(notices(result.data.help)).toBe(0);
  expect(result.stdout).not.toContain(REDACTED);
});

test.each([
  ["a file profile with showSecrets", { showSecrets: true }, {}],
  ["an environment profile with TENABLE_AXI_SHOW_SECRETS", undefined, { TENABLE_AXI_SHOW_SECRETS: "true" }],
  ["a hosted file profile that sets showSecrets", { showSecrets: true }, { TENABLE_AXI_HOSTED: "1" }],
])("shows vendor secrets for %s", async (_, profile, env) => {
  const result = await assets(fixture(profile, env));
  expect(result.data.assets[0].custom_meta).toEqual(everyType);
  expect(notices(result.data.help)).toBe(0);
});

test.each([
  ["a hosted file profile without the setting", {}, { TENABLE_AXI_HOSTED: "1" }],
  ["a hosted environment profile", undefined, { TENABLE_AXI_HOSTED: "1", TENABLE_AXI_SHOW_SECRETS: "true" }],
  ["a profile that sets showSecrets false", { showSecrets: false }, {}],
])("keeps vendor secrets hidden for %s", async (_, profile, env) => {
  const result = await assets(fixture(profile, env));
  expect(result.data.assets[0].custom_meta.password).toBe(REDACTED);
});

test.each([
  ["yes", undefined], ["", undefined], ["yes", {}], ["", {}],
])("an invalid TENABLE_AXI_SHOW_SECRETS %j fails closed, with profile %j", async (value, profile) => {
  const result = await assets(fixture(profile, { TENABLE_AXI_SHOW_SECRETS: value }));
  expect(result.data.error.code).toBe("CONFIG_INVALID");
  expect(result.requests).toHaveLength(0);
});

test("keeps the tool's own keys hidden in every encoding even with secrets shown", async () => {
  const secret = Buffer.from(syntheticKeys.secretKey);
  const encoded = [0, 1, 2].flatMap((offset) => {
    const bytes = Buffer.concat([Buffer.alloc(offset, "x"), secret]);
    return [bytes.toString("base64"), bytes.toString("base64url")];
  });
  const forms = [syntheticKeys.secretKey, encodeURIComponent(`${syntheticKeys.secretKey}/`), JSON.stringify(`"${syntheticKeys.accessKey}"`), ...encoded];
  const result = await assets(fixture({ showSecrets: true }), { forms });
  const shown: string[] = result.data.assets[0].custom_meta.forms;
  expect(shown).toHaveLength(forms.length);
  for (const text of shown) {
    expect(text).toContain(REDACTED);
    for (const piece of text.split(REDACTED)) expect(Buffer.from(piece, "base64").includes(secret)).toBe(false);
  }
  expect(result.stdout).not.toContain(syntheticKeys.secretKey);
  expect(result.stdout).not.toContain(syntheticKeys.accessKey);
});

test("keeps URL-encoded and JSON-escaped base64 forms of the tool's own key hidden", async () => {
  const key = "synthetic?>?~secret?>?~";
  const encoded = [0, 1, 2].map((offset) => Buffer.concat([Buffer.alloc(offset, "x"), Buffer.from(key)]).toString("base64"));
  const forms = encoded.flatMap((text) => [encodeURIComponent(text), text.replaceAll("/", "\\/")]);
  const result = await assets(fixture({ showSecrets: true }, { TENABLE_AXI_SECRET_KEY: key }), { forms });
  const shown: string[] = result.data.assets[0].custom_meta.forms;
  for (const [index, text] of shown.entries()) {
    expect(text).toContain(REDACTED);
    for (const piece of text.split(REDACTED)) {
      const plain = index % 2 === 0 ? decodeURIComponent(piece) : piece.replaceAll("\\/", "/");
      expect(Buffer.from(plain, "base64").includes(Buffer.from(key))).toBe(false);
    }
  }
  expect(notices(result.data.help)).toBe(0);
});

test("keeps private key blocks and JWTs hidden with secrets shown", async () => {
  const pem = "-----BEGIN PRIVATE KEY-----\nc3ludGhldGlj\n-----END PRIVATE KEY-----";
  const jwt = "eyJhbGciOiJub25lIn0.eyJzdWIiOiJzeW50aGV0aWMifQ.c2lnbmF0dXJl";
  const result = await assets(fixture({ showSecrets: true }), { pem, jwt, sas: "https://example.invalid/x?sig=synthetic-signature" });
  expect(result.data.assets[0].custom_meta).toEqual({ pem: REDACTED, jwt: REDACTED, sas: "https://example.invalid/x?sig=synthetic-signature" });
});

const categoryId = "00000000-0000-4000-8000-000000000001";
const signed = "Synthetic https://example.invalid/x?sig=synthetic-signature";
const category = { uuid: categoryId, name: "Region", reserved: false, description: signed };

test.each([
  [{}, `Synthetic https://example.invalid/x?sig=${REDACTED}`, 1],
  [{ showSecrets: true }, signed, 0],
] as const)("the switch covers write results: %j", async (profile, description, notice) => {
  const f = fixture(profile);
  const empty = { body: { categories: [], pagination: { total: 0, limit: 100, offset: 0 } } };
  const preview = await f.run(["tag", "category", "create", "--name", "Region"], [empty]);
  const result = await f.run(["tag", "category", "create", "--name", "Region", "--fields", "id,description", "--execute", "--confirm", preview.data.preview.confirm],
    [empty, empty, { body: category }]);
  expect(result.data.tag.description).toBe(description);
  expect(notices(result.data.help)).toBe(notice);
});

test("write previews keep hiding vendor secrets with secrets shown", async () => {
  const f = fixture({ showSecrets: true });
  const result = await f.run(["tag", "category", "update", "--id", categoryId, "--name", "Other"], [{ body: category }]);
  expect(result.data.kind).toBe("dry-run");
  expect(JSON.stringify(result.data.preview)).toContain(`sig=${REDACTED}`);
  expect(result.stdout).not.toContain("synthetic-signature");
  expect(notices(result.data.help)).toBe(0);
});

test.each([{}, { showSecrets: true }])("error texts redact the vendor reason and the tool's own keys: %j", async (profile) => {
  const f = fixture(profile);
  const result = await f.run(["asset", "list"], [{ status: 400, body: { message: `password: hunter22 for ${syntheticKeys.secretKey}` } }]);
  expect(result.code).toBe(1);
  expect(result.data.error.message).toBe("[REDACTED] for [REDACTED]");
});

test("the caller's own credential-named input is registered so an echo stays hidden", () => {
  const redactor = new SecretRedactor();
  redactor.showSecrets = true;
  redactor.callerSecrets({ nested: [{ password: "synthetic-caller-password", name: "short" }], apiKey: "tiny" });
  expect(redactor.payload({ echo: "synthetic-caller-password", name: "short", apiKey: "tiny" })).toEqual({ echo: REDACTED, name: "short", apiKey: "tiny" });
});

test("only keys of at least eight characters register encoded forms", () => {
  const redactor = new SecretRedactor();
  redactor.addCredential("seven77");
  expect(redactor.text("seven77")).toBe(REDACTED);
  expect(redactor.text(Buffer.from("seven77").toString("base64"))).toBe(Buffer.from("seven77").toString("base64"));
});

test("adds no notice when Tenable itself returned the marker and the only hidden secret was not printed", async () => {
  const f = fixture({});
  const empty = { body: { categories: [], pagination: { total: 0, limit: 100, offset: 0 } } };
  const preview = await f.run(["tag", "category", "create", "--name", "Region"], [empty]);
  const result = await f.run(["tag", "category", "create", "--name", "Region", "--fields", "id,description", "--execute", "--confirm", preview.data.preview.confirm],
    [empty, empty, { body: { ...category, description: REDACTED, token: "synthetic-unprinted-token" } }]);
  expect(result.data.tag.description).toBe(REDACTED);
  expect(result.stdout).not.toContain("synthetic-unprinted-token");
  expect(notices(result.data.help)).toBe(0);
});

test("vendor text cannot forge the internal mark for a hidden value", async () => {
  const f = fixture({});
  const forged = "\u{F8FF}tenable-axi-hidden\u{F8FF}";
  const empty = { body: { categories: [], pagination: { total: 0, limit: 100, offset: 0 } } };
  const preview = await f.run(["tag", "category", "create", "--name", "Region"], [empty]);
  const result = await f.run(["tag", "category", "create", "--name", "Region", "--fields", "id,description", "--execute", "--confirm", preview.data.preview.confirm],
    [empty, empty, { body: { ...category, description: forged, token: "synthetic-unprinted-token" } }]);
  expect(result.data.tag.description).toBe(forged);
  expect(result.stdout).not.toContain("synthetic-unprinted-token");
  expect(notices(result.data.help)).toBe(0);
});

test("adds no notice when only the tool's own key was hidden", async () => {
  const result = await assets(fixture({}), { note: `key ${syntheticKeys.secretKey}` });
  expect(result.data.assets[0].custom_meta).toEqual({ note: `key ${REDACTED}` });
  expect(notices(result.data.help)).toBe(0);
});

test("gives no notice for a text secret that is already the placeholder or the tool's own hidden key", async () => {
  const note = `X-ApiKeys: accessKey=${syntheticKeys.accessKey}; secretKey=${syntheticKeys.secretKey}\nX-ApiKeys: accessKey=${REDACTED}; secretKey=${REDACTED}`
    + `\nnext?token=${REDACTED}&a=1 Authorization: Bearer ${syntheticKeys.secretKey}`;
  const result = await assets(fixture({}), { note });
  expect(result.data.assets[0].custom_meta.note).toBe(`X-ApiKeys: ${REDACTED}\nX-ApiKeys: accessKey=${REDACTED}; secretKey=${REDACTED}`
    + `\nnext?token=${REDACTED}&a=1 Authorization: Bearer ${REDACTED}`);
  expect(notices(result.data.help)).toBe(0);
  const fresh = await assets(fixture({}), { note: `X-ApiKeys: accessKey=${REDACTED}; secretKey=synthetic-vendor-key` });
  expect(fresh.data.assets[0].custom_meta.note).toBe(`X-ApiKeys: ${REDACTED}`);
  expect(notices(fresh.data.help)).toBe(1);
});

test("hides lowercase percent-encoded forms of the tool's own keys, also in errors", async () => {
  const keys = { TENABLE_AXI_ACCESS_KEY: "synthetic?access>key/1", TENABLE_AXI_SECRET_KEY: "synthetic?secret>key+2" };
  const lower = (text: string) => encodeURIComponent(text).replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase());
  const encoded = [0, 1, 2].map((pad) => Buffer.from(`${"x".repeat(pad)}${keys.TENABLE_AXI_SECRET_KEY}tail`).toString("base64"));
  const meta = { echo: [lower(keys.TENABLE_AXI_ACCESS_KEY), lower(keys.TENABLE_AXI_SECRET_KEY), ...encoded.map(lower)].join(" ") };
  const read = await assets(fixture({ showSecrets: true }, keys), meta);
  expect(read.stdout).not.toMatch(/%3f|%3e|%2f|%2b/);
  expect(notices(read.data.help)).toBe(0);
  const failed = await fixture({}, keys).run(["asset", "list"], [{ status: 400, body: { message: `bad ${lower(keys.TENABLE_AXI_SECRET_KEY)}` } }]);
  expect(failed.stdout).not.toContain(lower(keys.TENABLE_AXI_SECRET_KEY));
  expect(failed.data.error.message).toBe("bad [REDACTED]");
});
