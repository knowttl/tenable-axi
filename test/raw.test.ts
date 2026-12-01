import { decode } from "@toon-format/toon";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { main } from "../src/cli.js";
import { constructTransport } from "../src/transport-core.js";
import { fakeTransport, syntheticKeys, type Reply } from "./support/fake-tenable.js";
import { localFixture } from "./support/local-cli.js";

const fixtures: ReturnType<typeof localFixture>[] = [];
const fileProfileKeys = { accessKey: "synthetic-profile-access", secretKey: "synthetic-profile-secret" };
function fixture(writes?: unknown) {
  const local = localFixture();
  fixtures.push(local);
  Object.assign(local.env, { TENABLE_AXI_ACCESS_KEY: syntheticKeys.accessKey, TENABLE_AXI_SECRET_KEY: syntheticKeys.secretKey,
    EXAMPLE_ACCESS_KEY: fileProfileKeys.accessKey, EXAMPLE_SECRET_KEY: fileProfileKeys.secretKey });
  local.config({ example: { accessKey: { env: "EXAMPLE_ACCESS_KEY" }, secretKey: { env: "EXAMPLE_SECRET_KEY" },
    ...(writes === undefined ? {} : { writes }) } });
  const credentials = { home: local.home, env: local.env };
  async function run(args: string[], replies: Reply[] = [], onChunk?: (chunk: Uint8Array) => void | Promise<void>, profile = ["--profile", "example"]) {
    const upstream = fakeTransport(replies.map((reply) => reply.body !== undefined
      ? { ...reply, headers: { "content-type": "application/json", ...reply.headers } } : reply), {});
    let stdout = "";
    let stderr = "";
    const chunks: Uint8Array[] = [];
    const previous = process.exitCode;
    process.exitCode = 0;
    try {
      await main(["raw", ...args, ...profile], { credentials, stdout: { write: (chunk) => { stdout += chunk; } },
        stderr: { write: (chunk) => { stderr += chunk; } }, rawOutput: (chunk) => { chunks.push(chunk); return onChunk?.(chunk); },
        transportFactory: (options) => constructTransport(options, { bindings: {}, fetch: upstream.fetch }),
      });
      return { code: process.exitCode, data: stdout ? decode(stdout) as Record<string, any> : {}, bytes: Buffer.concat(chunks), stderr, requests: upstream.requests };
    } finally { process.exitCode = previous; }
  }
  const journal = join(local.home, "state/tenable-axi/writes.log");
  const body = join(local.home, "body.json");
  writeFileSync(body, JSON.stringify({ name: "Example" }));
  return { ...local, run, journal, body };
}
afterEach(() => { for (const local of fixtures.splice(0)) local.cleanup(); });

const patch = (f: ReturnType<typeof fixture>) => ["--method", "PATCH", "--path", "/api/v1/example", "--body-file", f.body];

test("raw get exits after its deadline when stdout is stalled", async () => {
  const f = fixture();
  const script = `
    import { registerHooks } from "node:module";
    registerHooks({ resolve(specifier, context, next) {
      try { return next(specifier, context); }
      catch (error) {
        if (specifier.endsWith(".js")) return next(specifier.slice(0, -3) + ".ts", context);
        throw error;
      }
    } });
    const { main } = await import("./src/cli.ts");
    const { constructTransport } = await import("./src/transport-core.ts");
    let calls = 0;
    const transport = constructTransport({ keys: { accessKey: "synthetic-access", secretKey: "synthetic-secret" } }, {
      bindings: {}, now: () => Date.now() + (calls++ ? 19500 : 0),
      fetch: async () => new Response(new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); } })),
    });
    await main(["raw", "get", "--path", "/example", "--profile", "example"], {
      credentials: { home: ${JSON.stringify(f.home)}, env: ${JSON.stringify(f.env)} }, transportFactory: () => transport,
    });
  `;
  const child = spawn(process.execPath, ["--experimental-transform-types", "--disable-warning=ExperimentalWarning", "--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => { stderr += chunk; });
  const timeout = setTimeout(() => child.kill("SIGKILL"), 4000);
  const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((resolve) => child.on("exit", (code, signal) => resolve([code, signal])));
  clearTimeout(timeout);
  child.stdout.destroy();
  expect(stderr).toContain("DEADLINE_EXCEEDED");
  expect(signal).toBeNull();
  expect(code).toBe(1);
}, 6000);

test("raw get returns the upstream body for an arbitrary read route with its query", async () => {
  const f = fixture();
  const result = await f.run(["get", "--path", "/api/v1/t1/tags/properties", "--query", "limit=5&tag=a&tag=b"],
    [{ body: { items: [{ id: "a" }] } }]);
  expect(result.code).toBe(0);
  expect(result.bytes.toString()).toBe('{"items":[{"id":"a"}]}');
  expect(result.stderr).toBe("Content-Type: application/json\n");
  const url = new URL(result.requests[0]!.url);
  expect(url.pathname).toBe("/api/v1/t1/tags/properties");
  expect(url.searchParams.getAll("tag")).toEqual(["a", "b"]);
  expect(url.searchParams.get("limit")).toBe("5");
  expect(result.requests[0]!.init.method).toBe("GET");
});

test.each([
  "api/v1/t1/tags",
  "/api/v1/t1/tags?limit=1",
  "/api/v1/../t1/tags",
  "/api/v1//tags",
  "/api/v1/t1/%2e%2e/tags",
  "/users",
  "/api/v3/access-control/permissions",
  "/access-control/v1/roles",
  "/access-groups",
  "/v2/access-groups/example",
  "/credentials",
  "/filters/credentials",
  "/sensors/ot/linking-key",
  "/scanners/example/key",
  "/api-keys",
  "/api/v3/initiatives/example/share/example",
])("raw get refuses %s before any request", async (path) => {
  const f = fixture();
  const result = await f.run(["get", "--path", path]);
  expect(result.data.error.code).toBe("VALIDATION_ERROR");
  expect(result.requests).toHaveLength(0);
});

test.each(["POST", "PUT", "PATCH", "DELETE"])("raw write refuses access groups with %s before any request", async (method) => {
  const f = fixture();
  const result = await f.run(["write", "--method", method, "--path", "/v2/access-groups/example"]);
  expect(result.data.error.code).toBe("VALIDATION_ERROR");
  expect(result.requests).toHaveLength(0);
});

test.each([
  ["POST", "/sensors/ot/linking-key"], ["PUT", "/credentials/example"],
  ["PATCH", "/credentials/example"], ["DELETE", "/credentials/example"], ["POST", "/scanners/example/key"],
  ["POST", "/api/v3/initiatives/example/share/example"], ["DELETE", "/api/v3/initiatives/example/share/example"],
])("raw write refuses %s %s before any request", async (method, path) => {
  const f = fixture();
  const result = await f.run(["write", "--method", method, "--path", path]);
  expect(result.data.error.code).toBe("VALIDATION_ERROR");
  expect(result.requests).toHaveLength(0);
});

test("raw get streams non-JSON bytes with their content type", async () => {
  const f = fixture();
  const bytes = Buffer.from([0x1f, 0x8b, 0xff, 0x00]);
  const result = await f.run(["get", "--path", "/api/v1/export/example/download"],
    [{ bytes, headers: { "content-type": "application/gzip" } }]);
  expect(result.code).toBe(0);
  expect(result.bytes).toEqual(bytes);
  expect(result.stderr).toBe("Content-Type: application/gzip\n");
});

test.each([
  ["get", undefined], ["get", "application/json"], ["write", undefined], ["write", "application/json"],
])("raw %s streams ambiguous bytes before completion with content type %s", async (command, contentType) => {
  const f = fixture();
  const args = command === "write" ? ["write", ...patch(f)] : ["get", "--path", "/api/v1/export/example/download"];
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start(value) { controller = value; } });
  let observed!: (chunk: Uint8Array) => void;
  const firstChunk = new Promise<Uint8Array>((resolve) => { observed = resolve; });
  const pending = f.run(args, [{ stream, ...(contentType ? { headers: { "content-type": contentType } } : {}) }],
    (chunk) => { if (chunk.length) observed(chunk); });
  controller.enqueue(Buffer.from("123\n"));
  expect(Buffer.from(await firstChunk).toString()).toBe("123\n");
  controller.enqueue(Buffer.from("456\n"));
  controller.close();
  const result = await pending;
  expect(result.code).toBe(0);
  expect(result.bytes.toString()).toBe("123\n456\n");
});

test("raw get sends errors to stderr after a stream disconnects", async () => {
  const f = fixture();
  const bytes = Buffer.from([0x1f, 0x8b, 0xff, 0x00]);
  const result = await f.run(["get", "--path", "/api/v1/export/example/download"],
    [{ disconnectAfter: bytes, headers: { "content-type": "application/gzip" } }]);
  expect(result.code).toBe(1);
  expect(result.bytes).toEqual(bytes);
  expect(result.data).toEqual({});
  expect(result.stderr.startsWith("Content-Type: application/gzip\n")).toBe(true);
  expect(decode(result.stderr.slice("Content-Type: application/gzip\n".length))).toMatchObject({ error: { code: "TRANSPORT_FAILED" } });
});

test.each(["get", "write"])("raw %s waits for the output sink and reports its failure", async (command) => {
  const f = fixture();
  const args = command === "write" ? ["write", ...patch(f)] : ["get", "--path", "/api/v1/example"];
  let release!: () => void;
  let received!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const first = new Promise<void>((resolve) => { received = resolve; });
  const stream = new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(Buffer.from("first"));
    controller.enqueue(Buffer.from("second"));
    controller.close();
  } });
  const seen: string[] = [];
  const pending = f.run(args, [{ stream }], async (chunk) => {
    if (!chunk.length) return;
    seen.push(Buffer.from(chunk).toString());
    received();
    await blocked;
    throw new Error("output failed");
  });
  await first;
  expect(seen).toEqual(["first"]);
  release();
  const result = await pending;
  expect(seen).toEqual(["first"]);
  expect(result.bytes.toString()).toBe("first");
  expect(result.data).toEqual({});
  expect(result.code).toBe(1);
  expect(decode(result.stderr.slice("Content-Type: application/octet-stream\n".length))).toMatchObject({
    error: { code: command === "write" ? "OUTCOME_UNKNOWN" : "TRANSPORT_FAILED" },
  });
});

test("raw get removes a partial output file after a stream disconnects", async () => {
  const f = fixture();
  const out = join(f.home, "partial.gz");
  const result = await f.run(["get", "--path", "/api/v1/export/example/download", "--out", out],
    [{ disconnectAfter: Buffer.from([1, 2, 3]), headers: { "content-type": "application/gzip" } }]);
  expect(result.code).toBe(1);
  expect(result.data.error.code).toBe("TRANSPORT_FAILED");
  expect(existsSync(out)).toBe(false);
});

test.each([undefined, "application/json"])("raw get returns a large binary response with content type %s", async (contentType) => {
  const f = fixture();
  const bytes = Buffer.alloc(21 * 1024 * 1024, 0xff);
  const result = await f.run(["get", "--path", "/api/v1/export/example/download"],
    [{ bytes, ...(contentType ? { headers: { "content-type": contentType } } : {}) }]);
  expect(result.code).toBe(0);
  expect(result.bytes.equals(bytes)).toBe(true);
});

test.each([undefined, "application/json"])("raw write returns a large binary response with content type %s", async (contentType) => {
  const f = fixture();
  const bytes = Buffer.alloc(21 * 1024 * 1024, 0xff);
  const result = await f.run(["write", ...patch(f)],
    [{ bytes, ...(contentType ? { headers: { "content-type": contentType } } : {}) }]);
  expect(result.code).toBe(0);
  expect(result.bytes.equals(bytes)).toBe(true);
});

test("raw get saves downloaded bytes to a new output file", async () => {
  const f = fixture();
  const out = join(f.home, "chunk.gz");
  const bytes = Buffer.from([0x1f, 0x8b, 0xff, 0x00]);
  const result = await f.run(["get", "--path", "/api/v1/t1/inventory/export/example/download/1", "--out", out],
    [{ bytes, headers: { "content-type": "application/gzip" } }]);
  expect(result.code).toBe(0);
  expect(result.data).toMatchObject({ status: 200, contentType: "application/gzip", output: out });
  expect(readFileSync(out)).toEqual(bytes);
});

test("raw get refuses to overwrite an output file", async () => {
  const f = fixture();
  const out = join(f.home, "existing");
  writeFileSync(out, "original");
  const result = await f.run(["get", "--path", "/api/v1/export/example/download", "--out", out],
    [{ bytes: Buffer.from("replacement"), headers: { "content-type": "text/csv" } }]);
  expect(result.code).toBe(1);
  expect(readFileSync(out, "utf8")).toBe("original");
});

test("raw get passes through non-JSON bytes labelled as JSON", async () => {
  const f = fixture();
  const bytes = Buffer.from([0xff, 0x00]);
  const result = await f.run(["get", "--path", "/api/v1/example"], [{ bytes, headers: { "content-type": "application/json" } }]);
  expect(result.code).toBe(0);
  expect(result.bytes).toEqual(bytes);
});

test("raw write passes through a non-JSON response", async () => {
  const f = fixture();
  const bytes = Buffer.from([0xff, 0x00]);
  const result = await f.run(["write", ...patch(f)], [{ bytes, headers: { "content-type": "application/octet-stream" } }]);
  expect(result.code).toBe(0);
  expect(result.bytes).toEqual(bytes);
  expect(result.stderr).toBe("Content-Type: application/octet-stream\n");
});

test("raw write reports an unknown outcome without retry when the response stream disconnects", async () => {
  const f = fixture();
  const bytes = Buffer.from("partial");
  const result = await f.run(["write", ...patch(f)], [{ disconnectAfter: bytes, headers: { "content-type": "application/json" } }]);
  expect(result.code).toBe(1);
  expect(result.bytes).toEqual(bytes);
  expect(result.data).toEqual({});
  expect(decode(result.stderr.slice("Content-Type: application/json\n".length))).toMatchObject({
    error: { code: "OUTCOME_UNKNOWN" }, help: ["Read the target back before sending again; never replay"],
  });
  expect(result.requests).toHaveLength(1);
});

test.each(["declared length", "streamed bytes"])("raw write reports an unknown outcome when %s exceed the response limit", async (source) => {
  const f = fixture();
  const limit = 128 * 1024 * 1024;
  const stream = new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(Uint8Array.of(0xff));
    controller.enqueue(new Uint8Array(limit));
    controller.close();
  } });
  const declared = source === "declared length";
  const headers = declared ? { "content-length": String(limit + 1) } : undefined;
  const result = await f.run(["write", ...patch(f)], [{ stream, ...(headers ? { headers } : {}) }]);
  expect(result.code).toBe(1);
  expect(result.bytes).toEqual(declared ? Buffer.alloc(0) : Buffer.from([0xff]));
  expect(decode(result.stderr.slice("Content-Type: application/octet-stream\n".length))).toMatchObject({
    error: { code: "OUTCOME_UNKNOWN" }, help: ["Read the target back before sending again; never replay"],
  });
  expect(result.requests).toHaveLength(1);
});

test("raw get reports an upstream permission denial as a permission error", async () => {
  const f = fixture();
  const result = await f.run(["get", "--path", "/api/v1/t1/tags/properties"], [{ status: 403, body: { message: "Denied" } }]);
  expect(result.code).toBe(1);
  expect(result.data.error.code).toBe("PERMISSION_DENIED");
});

test("raw get still answers when forced read-only blocks writes", async () => {
  const f = fixture();
  f.env.TENABLE_AXI_READ_ONLY = "true";
  const result = await f.run(["get", "--path", "/api/v1/t1/tags/properties"], [{ body: { items: [] } }]);
  expect(result.code).toBe(0);
  expect(result.bytes.toString()).toBe('{"items":[]}');
});

test.each([
  ["a profile without write settings", undefined],
  ["a profile with writes disabled", { allowWrites: false, operations: [] }],
  ["a profile without raw-write in its operation list", { allowWrites: true, operations: [] }],
])("raw write sends the method, path, query and body once with %s and no confirmation or journal", async (_, writes) => {
  const f = fixture(writes);
  const result = await f.run(["write", ...patch(f), "--query", "mode=full"], [{ status: 200, body: { id: "example" } }]);
  expect(result.code).toBe(0);
  expect(result.bytes.toString()).toBe('{"id":"example"}');
  expect(result.requests).toHaveLength(1);
  const sent = result.requests[0]!;
  expect(sent.init.method).toBe("PATCH");
  expect(new Headers(sent.init.headers).get("X-ApiKeys")).toBe(`accessKey=${fileProfileKeys.accessKey}; secretKey=${fileProfileKeys.secretKey}`);
  expect(new URL(sent.url).pathname).toBe("/api/v1/example");
  expect(new URL(sent.url).searchParams.get("mode")).toBe("full");
  expect(JSON.parse(String(sent.init.body))).toEqual({ name: "Example" });
  expect(existsSync(f.journal)).toBe(false);
});

test.each(["POST", "PUT", "DELETE"])("raw write sends %s without a body", async (method) => {
  const f = fixture();
  const result = await f.run(["write", "--method", method, "--path", "/api/v1/example"], [{ status: 204 }]);
  expect(result.code).toBe(0);
  expect(result.requests).toHaveLength(1);
  expect(result.requests[0]!.init.method).toBe(method);
  expect(result.requests[0]!.init.body).toBeUndefined();
});

test.each(["0", "false"])("raw write sends when TENABLE_AXI_READ_ONLY is explicitly %s", async (value) => {
  const f = fixture();
  f.env.TENABLE_AXI_READ_ONLY = value;
  const result = await f.run(["write", ...patch(f)], [{ status: 200, body: {} }]);
  expect(result.code).toBe(0);
  expect(result.requests).toHaveLength(1);
});

test.each(["1", "true", "TRUE"])("raw write is refused before any request when TENABLE_AXI_READ_ONLY is %s", async (value) => {
  const f = fixture();
  f.env.TENABLE_AXI_READ_ONLY = value;
  const result = await f.run(["write", ...patch(f)]);
  expect(result.code).toBe(1);
  expect(result.data.error.code).toBe("WRITES_DISABLED");
  expect(result.requests).toHaveLength(0);
});

test("raw write is refused before any request with an environment profile", async () => {
  const f = fixture();
  const result = await f.run(["write", ...patch(f)], [], undefined, []);
  expect(result.code).toBe(1);
  expect(result.data.error.code).toBe("WRITES_DISABLED");
  expect(result.requests).toHaveLength(0);
});

test.each([
  ["--execute", []], ["--dry-run", []], ["--confirm", ["example"]], ["--intent-id", ["synthetic-intent"]],
])("raw write rejects the removed %s flag before any request", async (flag, values) => {
  const f = fixture();
  const result = await f.run(["write", ...patch(f), flag, ...values]);
  expect(result.code).toBe(2);
  expect(result.data.error).toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringMatching(new RegExp(`^Unknown .*: ${flag}$`)) });
  expect(result.requests).toHaveLength(0);
});

test("raw write refuses access-control fields in the body before any request", async () => {
  const f = fixture();
  writeFileSync(f.body, JSON.stringify({ name: "Example", permissions: ["admin"] }));
  const result = await f.run(["write", ...patch(f)]);
  expect(result.data.error.code).toBe("VALIDATION_ERROR");
  expect(result.requests).toHaveLength(0);
});

test.each(["POST", "PUT", "PATCH", "DELETE"])("raw %s refuses nested ACLs before any request", async (method) => {
  const f = fixture();
  writeFileSync(f.body, JSON.stringify({ nested: [{ acl: [] }] }));
  const result = await f.run(["write", "--method", method, "--path", "/shared-collections/example", "--body-file", f.body]);
  expect(result.data.error.code).toBe("VALIDATION_ERROR");
  expect(result.requests).toHaveLength(0);
});
