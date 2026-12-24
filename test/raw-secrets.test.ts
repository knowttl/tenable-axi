import { decode } from "@toon-format/toon";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { main } from "../src/cli.js";
import { REDACTED, SecretRedactor, SHOW_SECRETS_HINT } from "../src/redact.js";
import { fakeTransport, syntheticKeys, type Reply } from "./support/fake-tenable.js";
import { localFixture } from "./support/local-cli.js";

// Raw answers, hosted runs and the rules every printed value follows.
// Synthetic answers only, sent to a loopback fake.
const locals: ReturnType<typeof localFixture>[] = [];
afterEach(() => { for (const local of locals.splice(0)) local.cleanup(); vi.unstubAllGlobals(); });

const category = { uuid: "00000000-0000-4000-8000-000000000001", name: "Region", reserved: false, description: "Synthetic" };
const empty = { body: { categories: [], pagination: { total: 0, limit: 100, offset: 0 } } };
const secretAnswer = '{"id":1,"password":"synthetic-vendor-password"}';

function fixture(profile?: Record<string, unknown>, env: Record<string, string> = {}) {
  const local = localFixture();
  locals.push(local);
  Object.assign(local.env, { TENABLE_AXI_ACCESS_KEY: syntheticKeys.accessKey, TENABLE_AXI_SECRET_KEY: syntheticKeys.secretKey }, env);
  if (profile) local.config({ example: profile });
  const selector = profile ? ["--profile", "example"] : [];
  async function run(args: string[], replies: (Reply | "disconnect")[] = []) {
    const upstream = fakeTransport([...replies], {});
    vi.stubGlobal("fetch", upstream.fetch);
    let stdout = "", stderr = "";
    const chunks: Uint8Array[] = [];
    const previous = process.exitCode;
    process.exitCode = 0;
    try {
      await main([...args, ...selector], { credentials: { home: local.home, env: local.env }, stdout: { write: (chunk) => { stdout += chunk; } },
        stderr: { write: (chunk) => { stderr += chunk; } }, rawOutput: (chunk) => { chunks.push(chunk); } });
      return { code: process.exitCode, data: stdout ? decode(stdout) as Record<string, any> : {}, bytes: Buffer.concat(chunks), stderr, requests: upstream.requests };
    } finally { process.exitCode = previous; }
  }
  const create = ["tag", "category", "create", "--name", "Region"];
  async function named() {
    const preview = await run(create, [empty]);
    if (preview.data.kind !== "dry-run") return preview.data.error?.code as string;
    const result = await run([...create, "--execute", "--confirm", preview.data.preview.confirm], [empty, empty, { body: category }]);
    return result.data.kind as string ?? result.data.error?.code;
  }
  const body = join(local.home, "body.json");
  writeFileSync(body, JSON.stringify({ name: "Example" }));
  return { ...local, run, named, body };
}

const operation = "tags-create-tag-category";
const raw = (f: ReturnType<typeof fixture>, text = secretAnswer) => f.run(["raw", "get", "--path", "/api/v1/example"],
  [{ text, headers: { "content-type": "application/json" } }]);
const hidden = `{"id":1,"password":"${REDACTED}"}`;

// What main printed and allowed in a hosted run, and what this version must keep.
// main had no showSecrets and accepted only a complete writes object.
test.each([
  // [name, profile, env, raw get bytes, notice, named write]
  ["hosted, no setting", {}, { TENABLE_AXI_HOSTED: "1" }, secretAnswer, false, "WRITES_DISABLED"],
  ["credential revision marker, no setting", {}, { TENABLE_AXI_CREDENTIAL_REVISION: "synthetic-credential:1" }, secretAnswer, false, "WRITES_DISABLED"],
  ["hosted, complete writes", { writes: { allowWrites: true, operations: [operation] } }, { TENABLE_AXI_HOSTED: "1" }, secretAnswer, false, "success"],
  ["hosted, empty writes", { writes: {} }, { TENABLE_AXI_HOSTED: "1" }, secretAnswer, false, "WRITES_DISABLED"],
  ["hosted, allowWrites without operations", { writes: { allowWrites: true } }, { TENABLE_AXI_HOSTED: "1" }, secretAnswer, false, "OPERATION_NOT_WRITABLE"],
  ["hosted, operations without allowWrites", { writes: { operations: [operation] } }, { TENABLE_AXI_HOSTED: "1" }, secretAnswer, false, "WRITES_DISABLED"],
  ["hosted, showSecrets false", { showSecrets: false }, { TENABLE_AXI_HOSTED: "1" }, hidden, true, "WRITES_DISABLED"],
  ["hosted, showSecrets true", { showSecrets: true }, { TENABLE_AXI_HOSTED: "1" }, secretAnswer, false, "WRITES_DISABLED"],
  ["hosted environment profile", undefined, { TENABLE_AXI_HOSTED: "1" }, secretAnswer, false, "WRITES_DISABLED"],
  ["hosted environment profile, switch false", undefined, { TENABLE_AXI_HOSTED: "1", TENABLE_AXI_SHOW_SECRETS: "false" }, hidden, true, "WRITES_DISABLED"],
])("%s keeps main's raw answer and named write rule", async (_, profile, env, bytes, notice, write) => {
  const f = fixture(profile && { accessKey: { env: "TENABLE_AXI_ACCESS_KEY" }, secretKey: { env: "TENABLE_AXI_SECRET_KEY" }, ...profile }, env);
  const answer = await raw(f);
  expect(answer.code).toBe(0);
  expect(answer.bytes.toString()).toBe(bytes);
  expect(answer.stderr.includes(SHOW_SECRETS_HINT)).toBe(notice);
  expect(await f.named()).toBe(write);
  const rawWrite = await f.run(["raw", "write", "--method", "POST", "--path", "/api/v1/example", "--body-file", f.body],
    [{ text: secretAnswer, headers: { "content-type": "application/json" } }]);
  expect(rawWrite.code === 0 ? rawWrite.bytes.toString() : rawWrite.data.error.code).toBe(profile ? bytes : "WRITES_DISABLED");
});

test("named output keeps hiding vendor secrets in a hosted run without the setting", async () => {
  const f = fixture({ accessKey: { env: "TENABLE_AXI_ACCESS_KEY" }, secretKey: { env: "TENABLE_AXI_SECRET_KEY" } }, { TENABLE_AXI_HOSTED: "1" });
  const result = await f.run(["tag", "category", "list"], [{ body: { categories: [{ ...category, description: "x", token: "synthetic-vendor-token" }],
    pagination: { total: 1, limit: 100, offset: 0 } } }]);
  expect(JSON.stringify(result.data)).not.toContain("synthetic-vendor-token");
});

test.each([
  "/session/keys/", "/session/keys.json", "/SESSION/Keys", "/users/me/keys/", "/users/current/keys.json", "/users/007/keys", "/users/7/keys/.json",
])("refuses the tool's own key route %s with the switch off and on", async (path) => {
  for (const showSecrets of [false, true]) {
    const f = fixture({ accessKey: { env: "TENABLE_AXI_ACCESS_KEY" }, secretKey: { env: "TENABLE_AXI_SECRET_KEY" }, showSecrets });
    // The session says the selected key belongs to user 7.
    const result = await f.run(["raw", "get", "--path", path], [{ body: { id: 7 } }, { body: { accessKey: "x" } }]);
    expect(result.data.error.code).toBe("OPERATION_BLOCKED");
    expect(result.requests.filter((request) => !request.url.endsWith("/session"))).toHaveLength(0);
  }
});

test("sends connector credentials in a raw write body outside hosted runs and refuses them hosted", async () => {
  const profile = { accessKey: { env: "TENABLE_AXI_ACCESS_KEY" }, secretKey: { env: "TENABLE_AXI_SECRET_KEY" } };
  const outside = fixture(profile);
  writeFileSync(outside.body, JSON.stringify({ name: "connector", access_key: "synthetic-connector-access", secret_key: "synthetic-connector-secret" }));
  const sent = await outside.run(["raw", "write", "--method", "POST", "--path", "/api/v1/example", "--body-file", outside.body], [{ status: 204 }]);
  expect(sent.code).toBe(0);
  expect(sent.requests).toHaveLength(1);
  const hosted = fixture(profile, { TENABLE_AXI_HOSTED: "1" });
  writeFileSync(hosted.body, JSON.stringify({ credentials: { access_key: "synthetic-connector-access" } }));
  const refused = await hosted.run(["raw", "write", "--method", "POST", "--path", "/api/v1/example", "--body-file", hosted.body], [{ status: 204 }]);
  expect(refused.data.error.code).toBe("VALIDATION_ERROR");
  expect(refused.requests).toHaveLength(0);
});

test("hides the caller's own input secrets in a raw write answer outside hosted runs", async () => {
  const f = fixture({ accessKey: { env: "TENABLE_AXI_ACCESS_KEY" }, secretKey: { env: "TENABLE_AXI_SECRET_KEY" }, showSecrets: true });
  writeFileSync(f.body, JSON.stringify({ name: "connector", password: "synthetic-caller-password" }));
  const result = await f.run(["raw", "write", "--method", "POST", "--path", "/api/v1/example", "--body-file", f.body],
    [{ text: "created with synthetic-caller-password", headers: { "content-type": "text/plain" } }]);
  expect(result.bytes.toString()).toBe(`created with ${REDACTED}`);
});

test.each(["raw write", "named write"])("a 5xx answer to a %s is an unknown outcome", async (kind) => {
  const f = fixture({ accessKey: { env: "TENABLE_AXI_ACCESS_KEY" }, secretKey: { env: "TENABLE_AXI_SECRET_KEY" } });
  if (kind === "raw write") {
    const result = await f.run(["raw", "write", "--method", "POST", "--path", "/api/v1/example", "--body-file", f.body], [{ status: 503, body: { message: "busy" } }]);
    expect(result.data.error.code).toBe("OUTCOME_UNKNOWN");
    return;
  }
  const create = ["tag", "category", "create", "--name", "Region"];
  const preview = await f.run(create, [empty]);
  const result = await f.run([...create, "--execute", "--confirm", preview.data.preview.confirm], [empty, empty, { status: 502, body: { message: "busy" } }]);
  expect(result.data.error.code).toBe("OUTCOME_UNKNOWN");
  const journal = readFileSync(join(f.home, "state/tenable-axi/writes.log"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  expect(journal.at(-1)).toMatchObject({ kind: "outcome", result: "OUTCOME_UNKNOWN" });
});

const open = { accessKey: { env: "TENABLE_AXI_ACCESS_KEY" }, secretKey: { env: "TENABLE_AXI_SECRET_KEY" } };

test("skips a byte order mark for the decision and keeps it in unchanged output", async () => {
  const bom = "\ufeff";
  const changed = await raw(fixture(open), `${bom}${secretAnswer}`);
  expect(changed.bytes.toString()).toBe(`${bom}${hidden}`);
  expect(changed.stderr).toContain(SHOW_SECRETS_HINT);
  const same = await raw(fixture(open), `${bom}{"id":1}`);
  expect(same.bytes.toString()).toBe(`${bom}{"id":1}`);
});

test("hides each line of NDJSON and runs the text rules over other text that opens like JSON", async () => {
  const lines = await raw(fixture(open), `${secretAnswer}\n{"id":2}\n`);
  expect(lines.bytes.toString()).toBe(`${hidden}\n{"id":2}\n`);
  expect(lines.stderr).toContain(SHOW_SECRETS_HINT);
  const mixed = await raw(fixture(open), `${secretAnswer}\r\n{not json} ?sig=synthetic-signature\n-----BEGIN PRIVATE KEY-----\nc3ludGhldGlj\n-----END PRIVATE KEY-----\n${secretAnswer}`);
  expect(mixed.bytes.toString()).toBe(`${hidden}\r\n{not json} ?sig=${REDACTED}\n${REDACTED}\n${hidden}`);
  expect(mixed.stderr).toContain(SHOW_SECRETS_HINT);
  const text = await raw(fixture(open), "{not json} https://blob.invalid/?sv=1&sig=synthetic-signature#part");
  expect(text.bytes.toString()).toBe(`{not json} https://blob.invalid/?sv=1&sig=${REDACTED}#part`);
});

test("never prints the tool's own key in a streamed answer, also split over two chunks, with the switch off and on", async () => {
  for (const showSecrets of [false, true]) {
    const f = fixture({ ...open, showSecrets });
    const key = syntheticKeys.secretKey, half = Math.floor(key.length / 2);
    const stream = new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(Buffer.from(`plain ${key.slice(0, half)}`));
      controller.enqueue(Buffer.from(`${key.slice(half)} tail`));
      controller.close();
    } });
    const result = await f.run(["raw", "get", "--path", "/api/v1/example"], [{ stream, headers: { "content-type": "text/plain" } }]);
    expect(result.bytes.toString()).toBe(`plain ${REDACTED} tail`);
  }
});

test("keeps the digits of big integers when it hides a value", async () => {
  const result = await raw(fixture(open), '{"id":12345678901234567890123,"ratio":1.0e2,"password":"synthetic-vendor-password"}');
  expect(result.bytes.toString()).toBe(`{"id":12345678901234567890123,"ratio":1.0e2,"password":"${REDACTED}"}`);
});

test.each([
  [{ scanner_key: "v1", linking_key: "v2", "linking-key": "v3", api_key: "v4", apiKey: "v5", bearer_token: "v6", id_token: "v7", auth_token: "v8",
    passwd: "v9", passphrase: "v10", tokens: ["v11", "v12"], name: "kept" },
  { scanner_key: REDACTED, linking_key: REDACTED, "linking-key": REDACTED, api_key: REDACTED, apiKey: REDACTED, bearer_token: REDACTED, id_token: REDACTED,
    auth_token: REDACTED, passwd: REDACTED, passphrase: REDACTED, tokens: REDACTED, name: "kept" }],
  [{ scanners: [{ id: 1, linked: 1, key: "v1" }, { id: 2, key: "v2" }], next: { linked: 0, key: "v3" }, scanner_summary: { key: "kept" }, scanner_count: 1, key: "kept" },
    { scanners: [{ id: 1, linked: 1, key: REDACTED }, { id: 2, key: REDACTED }], next: { linked: 0, key: REDACTED }, scanner_summary: { key: "kept" }, scanner_count: 1, key: "kept" }],
  [{ scanner: { id: 1, key: "v1" }, other: { key: "kept" }, linking: { key: "v2" } }, { scanner: { id: 1, key: REDACTED }, other: { key: "kept" }, linking: { key: REDACTED } }],
  [{ credentials: { username: "kept", password: "v1" } }, { credentials: { username: "kept", password: REDACTED } }],
  [{ client_id: "v1", client_secret: "" }, { client_id: REDACTED, client_secret: "" }],
  [{ note: "a?access_token=v1&b=2 token=v2;x Authorization: Bearer v3, X-ApiKeys: accessKey=v4; secretKey=v5\nnext https://blob.invalid/?sig=v6#frag" },
    { note: `a?access_token=${REDACTED}&b=2 token=${REDACTED};x Authorization: Bearer ${REDACTED}, X-ApiKeys: ${REDACTED}\nnext https://blob.invalid/?sig=${REDACTED}#frag` }],
])("hides vendor secret names and text forms: %j", (input, expected) => {
  const redactor = new SecretRedactor();
  expect(redactor.finish(redactor.payload(input))).toEqual({ value: expected, hidden: true });
});

test("hides vendor secrets in error text from Tenable", async () => {
  const f = fixture(open);
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ2In0.c2ln";
  const result = await f.run(["raw", "write", "--method", "POST", "--path", "/api/v1/example", "--body-file", f.body],
    [{ status: 400, body: { message: `bad AccountKey=synthetic-account-key; ${jwt} https://blob.invalid/?sig=synthetic-sig#x` } }]);
  const text = JSON.stringify(result.data);
  expect(text).not.toMatch(/synthetic-account-key|synthetic-sig|c2ln/);
});

test("a truncated value never cuts a hidden value and still shows it as hidden", () => {
  const redactor = new SecretRedactor();
  const hiddenValue = (redactor.payload({ note: "AccountKey=synthetic-account-key" }) as { note: string }).note;
  for (const prefix of ["x".repeat(990), "x".repeat(1200)]) {
    const cut = redactor.shorten(`${prefix}${hiddenValue}`)!;
    expect(redactor.finish(cut)).toMatchObject({ hidden: true });
    expect(redactor.finish(cut).value).toContain(REDACTED);
  }
});

test("a cursor holds no internal mark and a resumed run still shows hidden values as hidden", () => {
  const first = new SecretRedactor(), second = new SecretRedactor();
  const pending = first.payload([{ id: 1, password: "synthetic-vendor-password" }]);
  const sealed = first.seal(pending);
  expect(JSON.stringify(sealed.value)).toBe(`[{"id":1,"password":"${REDACTED}"}]`);
  expect(second.finish(second.unseal(sealed.value, sealed.hidden))).toEqual({ value: [{ id: 1, password: REDACTED }], hidden: true });
  expect(second.finish(second.unseal([{ id: 1, password: REDACTED }], []))).toMatchObject({ hidden: false });
  second.showSecrets = true;
  expect(second.finish(second.unseal(sealed.value, sealed.hidden))).toMatchObject({ hidden: false });
});

const mixedEscapes = (text: string) => encodeURIComponent(text).replace(/%[0-9A-F]{2}/g, (escape, at: number) => at % 2 ? escape.toLowerCase() : escape);

test("never prints the tool's own keys in raw output of a hosted run without the setting, and leaves other bytes as main did", async () => {
  const keys = { TENABLE_AXI_ACCESS_KEY: "synthetic?access>key/1", TENABLE_AXI_SECRET_KEY: "synthetic?secret>key+2" };
  const echo = `{"echo":"${keys.TENABLE_AXI_SECRET_KEY} ${mixedEscapes(keys.TENABLE_AXI_ACCESS_KEY)} ${Buffer.from(keys.TENABLE_AXI_SECRET_KEY).toString("base64")}","password":"synthetic-vendor-password"}`;
  const f = fixture({}, { ...keys, TENABLE_AXI_HOSTED: "1" });
  const result = await raw(f, echo);
  expect(result.bytes.toString()).toBe(`{"echo":"${REDACTED} ${REDACTED} ${REDACTED}g==","password":"synthetic-vendor-password"}`);
  expect(result.stderr).not.toContain(SHOW_SECRETS_HINT);
  const plain = await raw(fixture({}, { TENABLE_AXI_HOSTED: "1" }));
  expect(plain.bytes.toString()).toBe(secretAnswer);
});

test("error texts hide the tool's own keys with mixed-case escapes and in base64 before they are cut", async () => {
  const keys = { TENABLE_AXI_ACCESS_KEY: "synthetic?access>key/1", TENABLE_AXI_SECRET_KEY: "synthetic?secret>key+2" };
  const encoded = Buffer.from(keys.TENABLE_AXI_SECRET_KEY).toString("base64");
  const message = `${"x".repeat(990)} ${mixedEscapes(keys.TENABLE_AXI_SECRET_KEY)} ${encoded}`;
  const result = await fixture({}, keys).run(["asset", "list"], [{ status: 400, body: { message: `bad ${mixedEscapes(keys.TENABLE_AXI_ACCESS_KEY)} ${encoded} ${message}` } }]);
  const text = JSON.stringify(result.data);
  expect(text).toContain("bad [REDACTED] [REDACTED]");
  expect(text).not.toMatch(/%3[fF]|%3[eE]/);
  expect(text).not.toContain(encoded.slice(0, 12));
});
