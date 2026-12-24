import { decode } from "@toon-format/toon";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { main } from "../src/cli.js";
import { fakeTransport, syntheticKeys, type Reply } from "./support/fake-tenable.js";
import { localFixture } from "./support/local-cli.js";

// One read/write choice for every kind of profile. No setting lets the key's
// Tenable role decide, a present setting restricts, and hosted runs keep the
// closed defaults they always had.
const category = { uuid: "00000000-0000-4000-8000-000000000001", name: "Region", reserved: false, description: "Synthetic" };
const empty = { body: { categories: [], pagination: { total: 0, limit: 100, offset: 0 } } };
const locals: ReturnType<typeof localFixture>[] = [];
afterEach(() => { for (const local of locals.splice(0)) local.cleanup(); vi.unstubAllGlobals(); });

function fixture(profile?: Record<string, unknown>, env: Record<string, string> = {}) {
  const local = localFixture();
  locals.push(local);
  Object.assign(local.env, { TENABLE_AXI_ACCESS_KEY: syntheticKeys.accessKey, TENABLE_AXI_SECRET_KEY: syntheticKeys.secretKey }, env);
  if (profile) local.config({ example: profile });
  const selector = profile ? ["--profile", "example"] : [];
  async function run(args: string[], replies: Reply[] = []) {
    const upstream = fakeTransport([...replies], {});
    vi.stubGlobal("fetch", upstream.fetch);
    let stdout = "";
    const previous = process.exitCode;
    process.exitCode = 0;
    try {
      await main([...args, ...selector], { credentials: { home: local.home, env: local.env }, stdout: { write: (chunk) => { stdout += chunk; } },
        rawOutput: () => {}, stderr: { write: () => true } });
      return { code: process.exitCode, data: stdout ? decode(stdout) as Record<string, any> : {}, requests: upstream.requests };
    } finally { process.exitCode = previous; }
  }
  const create = ["tag", "category", "create", "--name", "Region"];
  async function write() {
    const preview = await run(create, [empty]);
    if (preview.data.kind !== "dry-run") return { preview, result: preview };
    const result = await run([...create, "--execute", "--confirm", preview.data.preview.confirm], [empty, empty, { body: category }]);
    return { preview, result };
  }
  const rawWrite = () => run(["raw", "write", "--method", "DELETE", "--path", "/api/v1/example"], [{ status: 204 }]);
  return { ...local, run, write, rawWrite, journal: join(local.home, "state/tenable-axi/writes.log") };
}

test.each([
  ["a file profile", {}],
  ["an environment profile", undefined],
])("%s without a setting previews and sends named and raw writes", async (_, profile) => {
  const f = fixture(profile);
  const { preview, result } = await f.write();
  expect(preview.data).toMatchObject({ kind: "dry-run", preview: { operation: "tags-create-tag-category" } });
  expect(result.data).toMatchObject({ kind: "success", status: 200 });
  expect(result.requests.map((request) => request.init.method)).toEqual(["GET", "GET", "POST"]);
  expect(readFileSync(f.journal, "utf8")).toContain('"result":"SUCCESS"');
  expect((await f.rawWrite()).code).toBe(0);
  expect((await f.run(["auth", "status"])).data.readOnly).toBe(false);
});

test.each([
  ["a file profile", { writes: { allowWrites: true } }],
  ["an environment profile", undefined],
])("TENABLE_AXI_READ_ONLY wins over %s for previews, named and raw writes", async (_, profile) => {
  const f = fixture(profile, { TENABLE_AXI_READ_ONLY: "true" });
  const { preview } = await f.write();
  expect(preview.data.error.code).toBe("WRITES_DISABLED");
  expect(preview.requests).toHaveLength(0);
  expect((await f.rawWrite()).data.error.code).toBe("WRITES_DISABLED");
  expect((await f.run(["auth", "status"])).data.readOnly).toBe(true);
});

test("a profile that turns writes off refuses previews, named and raw writes before any request", async () => {
  const f = fixture({ writes: { allowWrites: false } });
  const { preview } = await f.write();
  expect(preview.data.error.code).toBe("WRITES_DISABLED");
  const raw = await f.rawWrite();
  expect(raw.data.error.code).toBe("WRITES_DISABLED");
  expect([...preview.requests, ...raw.requests]).toHaveLength(0);
  expect(existsSync(f.journal)).toBe(false);
});

test.each([
  ["allowWrites true", { allowWrites: true }],
  ["allowWrites true and the exact operation", { allowWrites: true, operations: ["tags-create-tag-category"] }],
  ["the exact operation alone", { operations: ["tags-create-tag-category"] }],
])("a profile with %s allows the named write", async (_, writes) => {
  const { result } = await fixture({ writes }).write();
  expect(result.data).toMatchObject({ kind: "success" });
});

test.each([
  ["another operation", ["tags-edit-tag-category"]],
  ["an empty list", []],
])("an operation list of %s keeps refusing the named write and its preview", async (_, operations) => {
  const f = fixture({ writes: { allowWrites: true, operations } });
  const { preview } = await f.write();
  expect(preview.data.error.code).toBe("OPERATION_NOT_WRITABLE");
  expect(preview.requests).toHaveLength(0);
  expect((await f.run(["auth", "status"])).data.readOnly).toBe(operations.length === 0);
});

test.each([
  ["TENABLE_AXI_HOSTED", "1"],
  ["TENABLE_AXI_CREDENTIAL_REVISION", "synthetic-credential:3"],
])("a hosted run marked by %s without a setting keeps today's behaviour", async (name, value) => {
  const f = fixture({}, { [name]: value });
  const { preview } = await f.write();
  expect(preview.data.error.code).toBe("WRITES_DISABLED");
  expect(preview.requests).toHaveLength(0);
  expect((await f.run(["auth", "status"])).data.readOnly).toBe(true);
  // Raw writes from a file profile were never gated by the write setting.
  expect((await f.rawWrite()).code).toBe(0);
  const forced = fixture({}, { [name]: value, TENABLE_AXI_READ_ONLY: "true" });
  expect((await forced.rawWrite()).data.error.code).toBe("WRITES_DISABLED");
});

test("a hosted environment profile can neither write nor turn writes on", async () => {
  const f = fixture(undefined, { TENABLE_AXI_HOSTED: "1" });
  expect((await f.write()).preview.data.error.code).toBe("WRITES_DISABLED");
  expect((await f.rawWrite()).data.error.code).toBe("WRITES_DISABLED");
});

test("a hosted run with allowWrites and the exact operation still writes", async () => {
  const f = fixture({ writes: { allowWrites: true, operations: ["tags-create-tag-category"] } }, { TENABLE_AXI_HOSTED: "1" });
  expect((await f.write()).result.data).toMatchObject({ kind: "success" });
  const other = fixture({ writes: { allowWrites: true } }, { TENABLE_AXI_HOSTED: "1" });
  expect((await other.write()).preview.data.error.code).toBe("OPERATION_NOT_WRITABLE");
});

test("an existing file with the old default keeps refusing named writes", async () => {
  const f = fixture({ writes: { allowWrites: false, operations: [] } });
  expect((await f.write()).preview.data.error.code).toBe("WRITES_DISABLED");
});

test.each(["yes", ""])("an invalid TENABLE_AXI_HOSTED %j fails closed", async (value) => {
  const f = fixture({}, { TENABLE_AXI_HOSTED: value });
  const { preview } = await f.write();
  expect(preview.data.error.code).toBe("CONFIG_INVALID");
  expect(preview.requests).toHaveLength(0);
});

test("an export start keeps needing --execute and --confirm and is not stopped by the write setting", async () => {
  const f = fixture({ writes: { allowWrites: false } });
  const preview = await f.run(["export", "asset", "start"]);
  expect(preview.data).toMatchObject({ kind: "dry-run", preview: { operation: "inventory-export-assets" } });
  const result = await f.run(["export", "asset", "start", "--execute", "--confirm", preview.data.preview.confirm],
    [{ body: { export_id: "00000000-0000-4000-8000-00000000000a" } }]);
  expect(result.code).toBe(0);
  expect(result.requests.map((request) => request.init.method)).toEqual(["POST"]);
});

test.each([401, 403])("a definite HTTP %s to a named write is reported as refused with the vendor's redacted reason", async (status) => {
  const f = fixture({});
  const preview = await f.run(["tag", "category", "create", "--name", "Region"], [empty]);
  const result = await f.run(["tag", "category", "create", "--name", "Region", "--execute", "--confirm", preview.data.preview.confirm],
    [empty, empty, { status, body: { message: `Denied for ${syntheticKeys.secretKey}` } }]);
  expect(result.code).toBe(1);
  expect(result.data.error).toMatchObject({ status, auditId: expect.any(String),
    message: `Tenable refused the write with HTTP ${status} and nothing was changed: Denied for [REDACTED]` });
  expect(readFileSync(f.journal, "utf8")).toContain('"result":"FAILED"');
});

test("a lost answer to a named write is never reported as refused", async () => {
  const f = fixture({});
  const preview = await f.run(["tag", "category", "create", "--name", "Region"], [empty]);
  const upstream = fakeTransport([empty, empty, "disconnect"], {});
  vi.stubGlobal("fetch", upstream.fetch);
  let stdout = "";
  await main(["tag", "category", "create", "--name", "Region", "--execute", "--confirm", preview.data.preview.confirm, "--profile", "example"],
    { credentials: { home: f.home, env: f.env }, stdout: { write: (chunk) => { stdout += chunk; } } });
  process.exitCode = 0;
  const error = (decode(stdout) as Record<string, any>).error;
  expect(error.code).toBe("OUTCOME_UNKNOWN");
  expect(error.message).not.toMatch(/refused|not sent/);
  expect(readFileSync(f.journal, "utf8")).toContain('"result":"OUTCOME_UNKNOWN"');
});
