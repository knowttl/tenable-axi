import { expect, test, vi } from "vitest";
import { redactErrorText, redactJwts, redactPrivateKeys, SecretRedactor } from "../src/redact.js";

// The regular expressions the redactor used before the linear scans.
const REDACTED = "***redacted***";
const oldPrivateKeys = (text: string) =>
  text.replace(/-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z]+ )*PRIVATE KEY-----/g, REDACTED);
const oldJwts = (text: string) => text.replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, REDACTED);

const pieces = ["-----BEGIN PRIVATE KEY-----", "-----BEGIN RSA PRIVATE KEY-----", "-----END PRIVATE KEY-----",
  "-----END EC PRIVATE KEY-----", "-----BEGIN CERTIFICATE-----", "eyJ", "eyJa", ".", "-", "_", "a", "Z", "9", " ", "\n", "x.y"];
let seed = 42;
const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
const sample = () => Array.from({ length: 1 + Math.floor(random() * 40) }, () => pieces[Math.floor(random() * pieces.length)]).join("");

test("hides at least what the old expressions hid, on random strings", () => {
  for (let i = 0; i < 20_000; i++) {
    const text = sample();
    const keys = redactPrivateKeys(text), jwts = redactJwts(text);
    expect(oldPrivateKeys(keys)).toBe(keys);
    expect(oldJwts(jwts)).toBe(jwts);
    if (oldPrivateKeys(text) !== text) expect(keys).not.toBe(text);
    if (oldJwts(text) !== text) expect(jwts).not.toBe(text);
  }
});

test("redacts private key blocks and JWTs in linear time on adversarial input", () => {
  const inputs = [
    "-----BEGIN PRIVATE KEY-----".repeat(20_000),
    "-----BEGIN A B C D E F G H I J K L M N O P ".repeat(20_000),
    "eyJa.".repeat(100_000),
    "eyJ".repeat(150_000),
    `${"eyJa-".repeat(50_000)}.b`,
  ];
  for (const input of inputs) {
    const started = performance.now();
    redactJwts(redactPrivateKeys(input));
    expect(performance.now() - started).toBeLessThan(1_000);
  }
});

test("keeps text replacement fast with many registered secrets", () => {
  const redactor = new SecretRedactor();
  for (let i = 0; i < 2_000; i++) redactor.addCredential(`synthetic-registered-secret-${i}`);
  const text = "ordinary text without any registered value ".repeat(20);
  const started = performance.now();
  for (let i = 0; i < 500; i++) redactor.text(text);
  expect(performance.now() - started).toBeLessThan(5_000);
  expect(redactor.text("synthetic-registered-secret-1999 and synthetic-registered-secret-7")).toBe(`${REDACTED} and ${REDACTED}`);
  redactor.add("synthetic-added-later");
  expect(redactor.text("synthetic-added-later")).toBe(REDACTED);
});

test("hides secrets in output and error text in linear time on adversarial input", () => {
  const own = { all: ["synthetic-key-0001"], first: ["synthetic-key-0001"] };
  for (const unit of ["AccountKey=a;", "?sig=AccountKey=", "password: ", "X-ApiKeys: a\n", "Authorization: Bearer ", "eyJa.b.", "eyJa.b.c ", "-eyJa", "synthetic-key-0001"]) {
    const input = unit.repeat(Math.ceil(400_000 / unit.length)), redactor = new SecretRedactor();
    redactor.addCredential("synthetic-key-0001");
    const started = performance.now();
    redactor.payload(input);
    redactErrorText(input, own);
    expect(performance.now() - started, unit).toBeLessThan(3_000);
  }
});

test("sorts the registered secrets once per change, not on every call", () => {
  const redactor = new SecretRedactor();
  for (let i = 0; i < 100; i++) redactor.add(`synthetic-registered-secret-${i}`);
  redactor.text("warm");
  const sort = vi.spyOn(Array.prototype, "sort");
  for (let i = 0; i < 100; i++) redactor.text("ordinary text");
  expect(sort).not.toHaveBeenCalled();
  redactor.add("synthetic-added-later");
  redactor.text("ordinary text");
  expect(sort).toHaveBeenCalledTimes(2);
  sort.mockRestore();
});

test("decides a raw answer from each new chunk only, in linear time", async () => {
  const { localFixture } = await import("./support/local-cli.js");
  const { fakeTransport, syntheticKeys } = await import("./support/fake-tenable.js");
  const { main } = await import("../src/cli.js");
  const local = localFixture();
  try {
    Object.assign(local.env, { TENABLE_AXI_ACCESS_KEY: syntheticKeys.accessKey, TENABLE_AXI_SECRET_KEY: syntheticKeys.secretKey });
    const space = Buffer.from(" ");
    const stream = new ReadableStream<Uint8Array>({ start(controller) {
      for (let i = 0; i < 100_000; i++) controller.enqueue(space);
      controller.enqueue(Buffer.from('{"id":1}'));
      controller.close();
    } });
    const upstream = fakeTransport([{ stream, headers: { "content-type": "application/json" } }], {});
    vi.stubGlobal("fetch", upstream.fetch);
    const chunks: Uint8Array[] = [];
    const started = performance.now();
    await main(["raw", "get", "--path", "/api/v1/example"], { credentials: { home: local.home, env: local.env },
      stdout: { write: () => true }, stderr: { write: () => true }, rawOutput: (chunk) => { chunks.push(chunk); } });
    expect(performance.now() - started).toBeLessThan(3_000);
    expect(Buffer.concat(chunks).toString().trim()).toBe('{"id":1}');
  } finally { local.cleanup(); vi.unstubAllGlobals(); process.exitCode = 0; }
});
