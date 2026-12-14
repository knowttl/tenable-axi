import { afterEach, expect, test, vi } from "vitest";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { transportBindings } from "../src/catalogue.js";
import { fakeHttpsTenable, fakeTransport, syntheticKeys, type Reply } from "./support/fake-tenable.js";
import { localFixture } from "./support/local-cli.js";

const asset = { id: "asset-1", name: "Example device", asset_class: "DEVICE", aes: 913 };
const finding = { id: "finding-1", name: "Example finding", severity: "HIGH", state: "ACTIVE" };
const software = { application: "example-app", publisher: "Example Publisher", extra_properties: { version: "1.2.3" } };
function page(data: unknown[], total?: number, offset = 0) {
  return { data, pagination: { offset, limit: 1000, ...(total === undefined ? {} : { total }) } };
}
const fixtures: ReturnType<typeof localFixture>[] = [];
function fixture() {
  const local = localFixture();
  fixtures.push(local);
  Object.assign(local.env, { TENABLE_AXI_ACCESS_KEY: syntheticKeys.accessKey, TENABLE_AXI_SECRET_KEY: syntheticKeys.secretKey });
  return { ...local, async run(args: string[], replies: (Reply | "disconnect" | "hang")[] = []) {
    const fake = fakeTransport(replies, transportBindings);
    return { ...await local.cli(args, {}, () => fake.transport), requests: fake.requests };
  } };
}
afterEach(() => { for (const fixture of fixtures.splice(0)) fixture.cleanup(); vi.useRealTimers(); });

test("asset investigation resolves one candidate and returns selected finding evidence", async () => {
  const result = await fixture().run(["asset", "investigate", "--query", "example-device", "--fields", "id,severity,cves"], [
    { body: page([asset], 1) }, { body: page([{ ...finding, extra_properties: { finding_cves: ["CVE-2026-0001"] } }], 1) },
  ]);
  expect(result).toMatchObject({ code: 0, data: {
    asset: { id: "asset-1", name: "Example device", class: "DEVICE", exposureScore: 913 },
    lookup: { count: 1, total: 1, complete: true },
    count: 1, total: 1, complete: true,
  } });
  expect(result.requests.map((request) => JSON.parse(String(request.init.body)))).toEqual([
    { query: { mode: "simple", text: "example-device" } },
    { filters: [{ property: "asset_id", operator: "=", value: ["asset-1"] }] },
  ]);
  expect(new URL(result.requests[0]!.url).searchParams.get("limit")).toBe("2");
  expect(new URL(result.requests[1]!.url).searchParams.get("extra_properties")).toBe("finding_cves");
  expect(result.data.findings).toEqual([{ id: "finding-1", severity: "HIGH", cves: ["CVE-2026-0001"] }]);
});

test("asset investigation exposes ambiguous candidates without reading findings", async () => {
  const result = await fixture().run(["asset", "investigate", "--query", "example"], [
    { body: page([asset, { ...asset, id: "asset-2" }], 3) },
  ]);
  expect(result).toMatchObject({ code: 1, data: { lookup: { assets: [{ id: "asset-1" }, { id: "asset-2" }],
    count: 2, total: 3, complete: false }, complete: false, error: { code: "ASSET_AMBIGUOUS" } } });
  expect(result.data).not.toHaveProperty("findings");
  expect(result.requests).toHaveLength(1);
});

test("asset investigation reports an unmatched selector without reading findings", async () => {
  const result = await fixture().run(["asset", "investigate", "--query", "missing-device"], [{ body: page([], 0) }]);
  expect(result).toMatchObject({ code: 1, data: { lookup: { assets: [], count: 0, total: 0, complete: true },
    complete: false, error: { code: "NOT_FOUND" } } });
  expect(result.requests).toHaveLength(1);
});

test.each([[], ["--query", "example", "--limit", "0"], ["--query", "example", "--fields", "id,id"]])(
  "asset investigation rejects invalid input before HTTP: %j", async (...flags) => {
    const result = await fixture().run(["asset", "investigate", ...flags]);
    expect(result).toMatchObject({ code: 2, data: { error: { code: "VALIDATION_ERROR" } } });
    expect(result.requests).toHaveLength(0);
  },
);

test("asset investigation shares the request budget and resumes findings through their list command", async () => {
  const f = fixture();
  const first = await f.run(["asset", "investigate", "--query", "example", "--all"], [
    { body: page([asset], 1) },
    ...Array.from({ length: 19 }, (_, offset) => ({ body: page([{ ...finding, id: `finding-${offset}` }], 20, offset) })),
  ]);
  expect(first).toMatchObject({ code: 0, data: { asset: { id: "asset-1" }, count: 19, total: 20,
    complete: false, reason: "REQUEST_BUDGET_EXCEEDED" } });
  expect(first.requests).toHaveLength(20);
  const resumed = await f.run(["finding", "list", "--all", "--filter", 'asset_id = ["asset-1"]', "--cursor", String(first.data.cursor)],
    [{ body: page([{ ...finding, id: "finding-19" }], 20, 19) }]);
  expect(resumed).toMatchObject({ code: 0, data: { findings: [{ id: "finding-19" }], count: 1, total: 20, complete: true } });
});

test("asset investigation retains asset and validated findings when a later finding page fails", async () => {
  const result = await fixture().run(["asset", "investigate", "--query", "example"], [
    { body: page([asset], 1) }, { body: page([finding], 2) }, { status: 403 },
  ]);
  expect(result).toMatchObject({ code: 1, data: { asset: { id: "asset-1" }, lookup: { complete: true },
    findings: [{ id: "finding-1" }], count: 1, total: 2, complete: false, reason: "READ_FAILED", error: { code: "PERMISSION_DENIED" } } });
});

test("asset investigation retains the asset when the first findings read is denied", async () => {
  const result = await fixture().run(["asset", "investigate", "--query", "example"], [
    { body: page([asset], 1) }, { status: 403 },
  ]);
  expect(result).toMatchObject({ code: 1, data: { asset: { id: "asset-1" }, findings: [], count: 0, total: null,
    complete: false, error: { code: "PERMISSION_DENIED" } } });
});

test("asset investigation never pivots from an incomplete single-candidate lookup", async () => {
  vi.useFakeTimers();
  const pending = fixture().run(["asset", "investigate", "--query", "example"], [{ body: page([asset], 2) }, "hang"]);
  await vi.advanceTimersByTimeAsync(20000);
  const result = await pending;
  expect(result).toMatchObject({ code: 0, data: { lookup: { count: 1, complete: false }, complete: false, reason: "DEADLINE_EXCEEDED" } });
  expect(result.data).not.toHaveProperty("findings");
  expect(result.requests).toHaveLength(2);
  expect(vi.getTimerCount()).toBe(0);
});

test.each([
  ["asset", asset, { id: "asset-1", name: "Example device", class: "DEVICE", exposureScore: 913 }],
  ["finding", finding, { ...finding, sensor_type: null }],
  ["software", software, { name: "example-app", version: "1.2.3", publisher: "Example Publisher" }],
] as const)("%s list renders compact defaults while tolerating beta fields", async (kind, row, expected) => {
  const result = await fixture().run([kind, "list"], [{ body: page([{ ...row, beta: { new_field: true } }], 1) }]);
  expect(result.code).toBe(0);
  expect(result.data).toMatchObject({ [kind === "software" ? kind : `${kind}s`]: [expected], count: 1, total: 1, complete: true });
  if (kind === "software") {
    expect(result.data.help).toContain("The pinned API exposes no stable software ID");
    expect(new URL(result.requests[0]!.url).searchParams.get("extra_properties")).toBe("version");
  }
});

test.each(["asset", "finding", "software"])("%s empty search is a definitive success", async (kind) => {
  const result = await fixture().run([kind, "list"], [{ body: page([], 0) }]);
  expect(result.code).toBe(0);
  expect(result.data).toMatchObject({ count: 0, total: 0, complete: true, message: expect.stringContaining("0 ") });
});

test.each([
  [403, { message: "Denied" }, "PERMISSION_DENIED", "EXPOSURE_MANAGEMENT.INVENTORY.INVENTORY.READ"],
  [400, { message: "Requested unknown_field not found", status: 400 }, "VALIDATION_ERROR", "asset properties"],
  [200, { data: [{ id: "asset-1", name: 123, asset_class: "DEVICE" }] }, "RESPONSE_INVALID", undefined],
  [200, { unexpected: [] }, "RESPONSE_INVALID", undefined],
  [200, { data: [], pagination: { total: "unknown", offset: 0, limit: 100 } }, "RESPONSE_INVALID", undefined],
] as const)("HTTP %i and invalid data fail without an empty success", async (status, body, code, hint) => {
  const result = await fixture().run(["asset", "list"], [{ status, body }]);
  expect(result.code).toBe(1);
  expect(result.data).toMatchObject({ error: { code } });
  expect(result.data).not.toHaveProperty("assets");
  if (hint) expect(JSON.stringify(result.data.help)).toContain(hint);
});

test.each([
  ["--unknown"], ["--limit", "2", "--limit", "3"], ["--all", "--limit", "1"], ["--limit", "0"],
  ["--offset", "-1"], ["--cursor", "bad", "--offset", "1"], ["--sort", "name:sideways"],
  ["--class", "INVALID"], ["--filter", 'name matches ["example"]'], ["--filter", 'aes >= [5]'],
  ["--filter", 'name = "example"'], ["--fields", "id,id"], ["--fields", "bad.field"], ["unexpected"],
])("rejects invalid arguments before credentials or HTTP: %j", async (...flags) => {
  const f = fixture();
  delete f.env.TENABLE_AXI_SECRET_KEY;
  const result = await f.run(["asset", "list", ...flags]);
  expect(result.code).toBe(2);
  expect(result.data).toMatchObject({ error: { code: "VALIDATION_ERROR" }, help: [expect.stringContaining("--limit")] });
  expect(result.requests).toHaveLength(0);
});

test("finding list help documents filter form, display fields, sensor_type and offset paging", async () => {
  const result = await fixture().run(["finding", "list", "--help"]);
  expect(result.code).toBe(0);
  expect(result.data.flags).toMatchObject({
    filter: expect.stringContaining('severity = ["HIGH"]'),
    fields: expect.stringContaining("display names: id, name, severity, state"),
  });
  expect(result.data.examples).toEqual(expect.arrayContaining([
    `tenable-axi finding list --filter 'severity = ["HIGH"]'`,
    `tenable-axi finding list --filter 'sensor_type = ["NESSUS"]'`,
    "tenable-axi finding list --limit 10000 --offset 10000 --sort finding_id:asc",
  ]));
});

test("inventory help lists the accepted display field names for each kind", async () => {
  expect((await fixture().run(["asset", "list", "--help"])).data.flags)
    .toMatchObject({ fields: expect.stringContaining("display names: id, name, class, exposureScore") });
  expect((await fixture().run(["software", "list", "--help"])).data.flags)
    .toMatchObject({ fields: expect.stringContaining("display names: name, version, publisher") });
  expect((await fixture().run(["finding", "properties", "--help"])).data.flags)
    .toMatchObject({ fields: expect.stringContaining("accepted: key, readable_name, operators, sortable, filterable, control, description") });
});

test.each(['severity=HIGH', 'severity = "HIGH"', 'severity matches ["HIGH"]'])(
  "wrong-form --filter names the correct form before credentials or HTTP: %s", async (filter) => {
    const f = fixture();
    delete f.env.TENABLE_AXI_SECRET_KEY;
    const result = await f.run(["finding", "list", "--filter", filter]);
    expect(result.code).toBe(2);
    expect(result.data).toMatchObject({ error: { message: expect.stringContaining(`--filter 'severity = ["HIGH"]'`) } });
    expect(result.requests).toHaveLength(0);
  });

test("search sends query, repeated filters, sort and class as documented server parameters", async () => {
  const result = await fixture().run(["asset", "list", "--query", "example", "--filter", 'aes >= ["500"]',
    "--filter", 'name not contains ["old"]', "--class", "DEVICE", "--sort", "aes:desc", "--offset", "5", "--limit", "2"],
  [{ body: page([asset], 6, 5) }]);
  expect(result.code).toBe(0);
  expect(result.requests[0]!.init.method).toBe("POST");
  expect(JSON.parse(result.requests[0]!.init.body as string)).toEqual({ query: { mode: "simple", text: "example" }, filters: [
    { property: "aes", operator: ">=", value: ["500"] }, { property: "name", operator: "not contains", value: ["old"] },
    { property: "asset_class", operator: "=", value: ["DEVICE"] },
  ] });
  expect(new URL(result.requests[0]!.url).searchParams.toString()).toBe("sort=aes%3Adesc&offset=5&limit=2");
});

test("flat filter files constrain the search without adding a second filter grammar", async () => {
  const f = fixture();
  const path = join(f.home, "filter.json");
  writeFileSync(path, JSON.stringify([{ property: "severity", operator: "=", value: ["HIGH"] }]));
  const result = await f.run(["finding", "list", "--filter-file", path], [{ body: page([finding], 1) }]);
  expect(result.code).toBe(0);
  expect(JSON.parse(result.requests[0]!.init.body as string).filters).toEqual([{ property: "severity", operator: "=", value: ["HIGH"] }]);
});

test.each([
  { and: [{ property: "name", operator: "=", value: ["example"] }] },
  [{ property: "name", operator: "=", value: ["example"], or: [] }],
])("nested filter files fail before credentials with the supported shape", async (value) => {
  const f = fixture();
  delete f.env.TENABLE_AXI_SECRET_KEY;
  const path = join(f.home, "filter.json");
  writeFileSync(path, JSON.stringify(value));
  const result = await f.run(["asset", "list", "--filter-file", path]);
  expect(result.code).toBe(2);
  expect(result.data).toMatchObject({ error: { message: expect.stringContaining("flat array") } });
  expect(result.requests).toHaveLength(0);
});

test.each(["asset", "finding", "software"])("%s properties decodes its documented envelope", async (kind) => {
  const property = { key: "name", readable_name: "Name", operators: ["=", "match"], sortable: true, filterable: true, beta: "ignored" };
  const result = await fixture().run([kind, "properties"], [{ body: { [kind === "asset" ? "properties" : "data"]: [property] } }]);
  expect(result.code).toBe(0);
  expect(result.data).toMatchObject({ properties: [{ key: "name", operators: ["=", "match"] }], count: 1, total: null, complete: true });
  expect(result.requests[0]!.init.method).toBe("GET");
  expect(new URL(result.requests[0]!.url).search).toBe("");
});

test("asset properties sends exploded asset_classes through verified HTTPS", async () => {
  const fake = await fakeHttpsTenable([{ body: { properties: [] } }]);
  try {
    const f = fixture();
    const result = await f.cli(["asset", "properties", "--asset-classes", "DEVICE,ACCOUNT"], {}, () => fake.transport(transportBindings));
    expect(result.code).toBe(0);
    expect(fake.requests[0]!.url).toBe("/api/v1/t1/inventory/assets/properties?asset_classes=DEVICE&asset_classes=ACCOUNT");
  } finally { await fake.close(); }
});

test("asset properties normalizes the data envelope", async () => {
  const result = await fixture().run(["asset", "properties"], [{ body: { data: [
    { key: "asset_id", readable_name: "Asset ID", operators: ["="], sortable: true, filterable: true },
  ] } }]);
  expect(result.code).toBe(0);
  expect(result.data).toMatchObject({ properties: [{ key: "asset_id", readable_name: "Asset ID" }], count: 1, complete: true });
});

test.each(["asset", "finding"])("%s show uses an exact ID filter", async (kind) => {
  const row = kind === "asset" ? asset : finding;
  const result = await fixture().run([kind, "show", "--id", row.id], [{ body: page([row], 1) }]);
  expect(result.code).toBe(0);
  expect(result.data).toHaveProperty(`${kind}.id`, row.id);
  expect(JSON.parse(result.requests[0]!.init.body as string)).toEqual({ filters: [{ property: `${kind}_id`, operator: "=", value: [row.id] }] });
});

test.each([[[], "NOT_FOUND"], [[{ ...asset, id: "wrong-id" }], "RESPONSE_INVALID"], [[asset, asset], "RESPONSE_INVALID"]])(
  "exact show refuses absent, mismatched or ambiguous data: %j", async (data, code) => {
    const result = await fixture().run(["asset", "show", "--id", "asset-1"], [{ body: page(data as unknown[], (data as unknown[]).length) }]);
    expect(result.code).toBe(1);
    expect(result.data).toMatchObject({ error: { code } });
  },
);

test("requested extra fields are fetched and truncated with original size and an escape hatch", async () => {
  const f = fixture();
  const args = ["finding", "show", "--id", "finding-1", "--fields", "id,description", "--extra-properties", "solution"];
  const body = page([{ id: "finding-1", extra_properties: { description: "x".repeat(1200), solution: "fix" } }], 1);
  const preview = await f.run(args, [{ body }]);
  expect(preview.code).toBe(0);
  expect(preview.data).toMatchObject({ finding: { id: "finding-1", description: expect.stringContaining("1200 chars total") },
    help: [expect.stringContaining("--full")] });
  expect(new URL(preview.requests[0]!.url).searchParams.get("extra_properties")).toBe("description,solution");
  const full = await f.run([...args, "--full"], [{ body }]);
  expect(full.data).toEqual({ finding: { id: "finding-1", description: "x".repeat(1200), solution: "fix" } });
});

test("extra properties without selected fields are projected instead of silently dropped", async () => {
  const result = await fixture().run(["asset", "list", "--extra-properties", "sources"],
    [{ body: page([{ ...asset, extra_properties: { sources: ["scanner"] } }], 1) }]);
  expect(result.code).toBe(0);
  expect(result.data).toMatchObject({ assets: [{ id: "asset-1", sources: ["scanner"] }] });
  expect(new URL(result.requests[0]!.url).searchParams.get("extra_properties")).toBe("sources");
});

test("absent selected properties render null", async () => {
  const result = await fixture().run(["asset", "list", "--fields", "id,name,fqdns"], [{ body: page([{ id: "asset-1" }], 1) }]);
  expect(result.code).toBe(0);
  expect(result.data.assets).toEqual([{ id: "asset-1", name: null, fqdns: null }]);
});

test.each([
  [["asset", "show", "--id", "asset-1"], asset, "broken"],
  [["finding", "list"], finding, null],
  [["finding", "show", "--id", "finding-1"], finding, []],
  [["software", "list"], software, 12],
  [["asset", "list", "--fields", "id,fqdns"], asset, false],
  [["asset", "list", "--extra-properties", "sources"], asset, "broken"],
] as const)("%j rejects a malformed selected extra-properties container", async (args, row, extra) => {
  const result = await fixture().run([...args], [{ body: page([{ ...row, extra_properties: extra }], 1) }]);
  expect(result.code).toBe(1);
  expect(result.data).toMatchObject({ error: { code: "RESPONSE_INVALID" } });
});

test("selected views validate present fields without requiring unrendered fields", async () => {
  const f = fixture();
  const minimal = await f.run(["asset", "list", "--fields", "id"], [{ body: page([{ id: "asset-1" }], 1) }]);
  expect(minimal.code).toBe(0);
  expect(minimal.data.assets).toEqual([{ id: "asset-1" }]);
  const malformed = await f.run(["asset", "list", "--fields", "id,description"], [{ body: page([{ id: "asset-1", extra_properties: { description: 12 } }], 1) }]);
  expect(malformed.code).toBe(1);
  expect(malformed.data).toMatchObject({ error: { code: "RESPONSE_INVALID" } });
});

test("bounded all retains rows at the request budget and resumes the next offset", async () => {
  const f = fixture();
  const first = await f.run(["asset", "list", "--all"], Array.from({ length: 20 }, (_, offset) => ({ body: page([{ ...asset, id: `asset-${offset}` }], 21, offset) })));
  expect(first.code).toBe(0);
  expect(first.requests).toHaveLength(20);
  expect(first.data).toMatchObject({ count: 20, total: 21, complete: false, reason: "REQUEST_BUDGET_EXCEEDED", cursor: expect.any(String) });
  const resumed = await f.run(["asset", "list", "--all", "--cursor", first.data.cursor as string], [{ body: page([{ ...asset, id: "asset-20" }], 21, 20) }]);
  expect(resumed.code).toBe(0);
  expect(resumed.data).toMatchObject({ assets: [{ id: "asset-20" }], count: 1, total: 21, complete: true });
  expect(new URL(resumed.requests[0]!.url).searchParams.get("offset")).toBe("20");
});

test("row budget stops at ten thousand and full does not widen it", async () => {
  const result = await fixture().run(["asset", "list", "--all", "--full", "--fields", "id"], Array.from({ length: 10 }, (_, pageIndex) => ({
    body: page(Array.from({ length: 1000 }, (_, index) => ({ id: `asset-${pageIndex * 1000 + index}` })), 10001, pageIndex * 1000),
  })));
  expect(result.code).toBe(0);
  expect(result.data).toMatchObject({ count: 10000, complete: false, reason: "ROW_BUDGET_EXCEEDED", cursor: expect.any(String) });
  expect(result.requests).toHaveLength(10);
}, 15000);

test("resume preserves a within-page position without skipping unreturned rows", async () => {
  const f = fixture();
  const body = page([asset, { ...asset, id: "asset-2" }, { ...asset, id: "asset-3" }], 3);
  const first = await f.run(["asset", "list", "--limit", "1"], [{ body }]);
  expect(first.data).toMatchObject({ count: 1, complete: false });
  const second = await f.run(["asset", "list", "--limit", "2", "--cursor", first.data.cursor as string], [{ body }]);
  expect(second.data).toMatchObject({ assets: [{ id: "asset-2" }, { id: "asset-3" }], count: 2, complete: true });
});

test.each([["--query", "changed"], ["--sort", "name:asc"], ["--fields", "id"], ["--filter", 'name = ["changed"]']])(
  "resume rejects changed scope before HTTP: %j", async (...args) => {
    const f = fixture();
    const first = await f.run(["asset", "list", "--limit", "1"], [{ body: page([asset], 2) }]);
    const result = await f.run(["asset", "list", "--cursor", first.data.cursor as string, ...args]);
    expect(result.code).toBe(2);
    expect(result.data).toMatchObject({ error: { message: expect.stringContaining("Cursor belongs") } });
    expect(result.requests).toHaveLength(0);
  },
);

test("resume rejects different profiles and operation namespaces", async () => {
  const f = fixture();
  const first = await f.run(["asset", "list", "--limit", "1"], [{ body: page([asset], 2) }]);
  f.config({ different: {} });
  const differentProfile = await f.run(["asset", "list", "--profile", "different", "--cursor", first.data.cursor as string]);
  const differentOperation = await f.run(["finding", "list", "--cursor", first.data.cursor as string]);
  expect(differentProfile.code).toBe(2);
  expect(differentOperation.code).toBe(2);
  expect(differentProfile.requests).toHaveLength(0);
  expect(differentOperation.requests).toHaveLength(0);
});

test.each([
  { body: page([{ ...asset, id: "asset-2" }], 2, 0) },
  { body: page([{ id: "asset-2", name: 123 }], 2, 1) },
  { status: 403, body: { message: "Denied" } },
] as Reply[])("partial failures retain only validated rows and exit nonzero", async (reply) => {
  const result = await fixture().run(["asset", "list", "--all"], [{ body: page([asset], 2) }, reply]);
  expect(result.code).toBe(1);
  expect(result.data).toMatchObject({ assets: [{ id: "asset-1" }], count: 1, complete: false, error: { code: expect.any(String) }, cursor: expect.any(String) });
});

test.each([
  ["asset", "name:asc", "asset_name:asc"], ["asset", "class:desc", "asset_class:desc"],
  ["asset", "id:asc", "asset_id:asc"], ["asset", "exposureScore:desc", "aes:desc"],
  ["finding", "name:asc", "finding_name:asc"], ["finding", "id:asc", "finding_id:asc"],
  ["software", "name:asc", "application:asc"], ["finding", "severity:desc", "severity:desc"],
])("%s maps sort %s to %s", async (kind, sort, expected) => {
  const result = await fixture().run([kind, "list", "--sort", sort], [{ body: page([], 0) }]);
  expect(result.code).toBe(0);
  expect(new URL(result.requests[0]!.url).searchParams.get("sort")).toBe(expected);
});

test("unknown sort properties name the valid choices before HTTP", async () => {
  const result = await fixture().run(["asset", "list", "--sort", "unknown:asc"]);
  expect(result.code).toBe(2);
  expect(result.data).toMatchObject({ error: { message: expect.stringContaining("asset_name") } });
  expect(result.requests).toHaveLength(0);
});

test("resume hints preserve shell-quoted filters without JSON backslashes", async () => {
  const result = await fixture().run(["asset", "list", "--limit", "1", "--filter", 'asset_name contains ["X"]'],
    [{ body: page([asset], 2) }]);
  expect(result.code).toBe(0);
  expect(result.data.help).toContain('Run tenable-axi asset list --limit \'1\' --filter \'asset_name contains ["X"]\' --cursor <cursor> to resume; offset paging does not provide snapshot isolation');
});

test("full-text and discovery hints quote config paths and embedded apostrophes", async () => {
  const f = fixture();
  const path = f.config();
  const result = await f.run(["asset", "list", "--config", path, "--filter", `asset_name contains ["O'Brien"]`],
    [{ body: page([{ ...asset, name: "x".repeat(1200) }], 1) }]);
  expect(result.code).toBe(0);
  expect(result.data.help).toContain(`Run tenable-axi asset properties --config '${path}'`);
  expect(result.data.help).toContain(`Run tenable-axi asset list --config '${path}' --filter 'asset_name contains ["O'\\''Brien"]' --full to read complete text`);
});

test.each([
  ["asset", asset, { fqdns: ["device.example"], last_observed_at: "2026-01-01T00:00:00Z" },
    { fqdns: ["device.example"], last_observed_at: "2026-01-01T00:00:00Z" }],
  ["finding", finding, { finding_cves: ["CVE-2026-0001"], sensor_type: "NESSUS" },
    { cves: ["CVE-2026-0001"], sensor_type: "NESSUS" }],
] as const)("%s show includes the richer documented defaults", async (kind, row, wireExtra, expected) => {
  const result = await fixture().run([kind, "show", "--id", row.id], [{ body: page([{ ...row,
    ...(kind === "finding" ? { asset_id: "asset-1" } : {}), extra_properties: wireExtra }], 1) }]);
  expect(result.code).toBe(0);
  expect(result.data[kind]).toMatchObject(expected);
  if (kind === "finding") expect(result.data.finding).toMatchObject({ asset_id: "asset-1" });
  expect(new URL(result.requests[0]!.url).searchParams.get("extra_properties")).toBe(Object.keys(wireExtra).sort().join(","));
});

test("finding list includes its sensor source by default", async () => {
  const result = await fixture().run(["finding", "list"], [{ body: page([{ ...finding, extra_properties: { sensor_type: "NESSUS" } }], 1) }]);
  expect(result.code).toBe(0);
  expect(result.data.findings).toMatchObject([{ sensor_type: "NESSUS" }]);
});

test.each([
  [["asset", "show", "--id", "asset-1"], asset, { fqdns: 42 }],
  [["asset", "show", "--id", "asset-1"], asset, { fqdns: [42] }],
  [["asset", "show", "--id", "asset-1"], asset, { last_observed_at: 42 }],
  [["finding", "show", "--id", "finding-1"], finding, { finding_cves: "CVE-2026-0001" }],
  [["finding", "show", "--id", "finding-1"], finding, { finding_cves: [42] }],
  [["finding", "list"], finding, { sensor_type: ["NESSUS"] }],
  [["asset", "list", "--fields", "id,fqdns"], asset, { fqdns: null }],
  [["asset", "show", "--id", "asset-1", "--fields", "last_observed_at"], asset, { last_observed_at: [] }],
  [["finding", "list", "--fields", "id,cves"], finding, { finding_cves: {} }],
  [["finding", "show", "--id", "finding-1", "--fields", "sensor_type"], finding, { sensor_type: 42 }],
  [["asset", "list", "--extra-properties", "fqdns"], asset, { fqdns: false }],
  [["finding", "list", "--extra-properties", "finding_cves"], finding, { finding_cves: "CVE-2026-0001" }],
  [["finding", "list", "--extra-properties", "last_observed_at"], finding, { last_observed_at: 42 }],
] as const)("%j rejects a malformed known extra field: %j", async (args, row, extra) => {
  const result = await fixture().run([...args], [{ body: page([{ ...row, extra_properties: extra }], 1) }]);
  expect(result.code).toBe(1);
  expect(result.data).toMatchObject({ error: { code: "RESPONSE_INVALID" } });
});

test.each([
  ["asset", asset, "fqdns,last_observed_at", { fqdns: [], last_observed_at: "2026-01-01T00:00:00Z" },
    { fqdns: [], last_observed_at: "2026-01-01T00:00:00Z" }, { fqdns: null, last_observed_at: null }],
  ["finding", finding, "cves,sensor_type,last_observed_at", { finding_cves: [], sensor_type: "NESSUS", last_observed_at: "2026-01-01T00:00:00Z" },
    { cves: [], sensor_type: "NESSUS", last_observed_at: "2026-01-01T00:00:00Z" }, { cves: null, sensor_type: null, last_observed_at: null }],
] as const)("%s explicit known extras retain valid values and null for absence", async (kind, row, fields, wireExtra, expected, missing) => {
  const f = fixture();
  const args = [kind, "show", "--id", row.id, "--fields", fields];
  const present = await f.run(args, [{ body: page([{ ...row, extra_properties: wireExtra }], 1) }]);
  expect(present.code).toBe(0);
  expect(present.data[kind]).toEqual(expected);
  const absent = await f.run(args, [{ body: page([{ ...row, extra_properties: {} }], 1) }]);
  expect(absent.code).toBe(0);
  expect(absent.data[kind]).toEqual(missing);
});

test("finding summary counts each published severity and sensor value without listing findings", async () => {
  const result = await fixture().run(["finding", "summary"],
    Array.from({ length: 19 }, (_, index) => ({ body: page([], index) })));
  expect(result.code).toBe(0);
  expect(result.data).toMatchObject({ complete: true, severity: expect.arrayContaining([{ value: "Info", total: 0 }, { value: "Low", total: 1 }]),
    sensor_type: expect.arrayContaining([{ value: "NESSUS", total: 16 }]) });
  expect(result.requests).toHaveLength(19);
  expect(result.requests.map((request) => new URL(request.url).search)).toEqual(Array(19).fill("?offset=0&limit=1"));
  expect(JSON.parse(result.requests[0]!.init.body as string)).toEqual({ filters: [
    { property: "severity", operator: "=", value: ["Info"] },
  ] });
  expect(JSON.parse(result.requests[16]!.init.body as string)).toEqual({ filters: [{ property: "sensor_type", operator: "=", value: ["NESSUS"] }] });
});

test.each([
  ["--query", "example"], ["--filter", 'state = ["ACTIVE"]'], ["--filter-file", "filters.json"],
])("finding summary rejects %s before credentials or HTTP", async (...flags) => {
  const f = fixture();
  delete f.env.TENABLE_AXI_SECRET_KEY;
  const result = await f.run(["finding", "summary", ...flags]);
  expect(result.code).toBe(2);
  expect(result.data).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
  expect(result.requests).toHaveLength(0);
});

test("finding summary retains completed counts when a read fails", async () => {
  const result = await fixture().run(["finding", "summary"], [{ body: page([], 17) }, { status: 403 }]);
  expect(result.code).toBe(1);
  expect(result.data).toMatchObject({ complete: false, severity: [{ value: "Info", total: 17 }], error: { code: "PERMISSION_DENIED" } });
  expect(result.requests).toHaveLength(2);
});

test("finding summary refuses an absent total instead of inventing a count", async () => {
  const result = await fixture().run(["finding", "summary"], [{ body: { data: [] } }]);
  expect(result.code).toBe(1);
  expect(result.data).toMatchObject({ error: { code: "RESPONSE_INVALID" } });
});

test("finding summary retains completed counts when the shared deadline expires", async () => {
  vi.useFakeTimers();
  const pending = fixture().run(["finding", "summary"], [{ body: page([], 17) }, "hang"]);
  await vi.advanceTimersByTimeAsync(20000);
  const result = await pending;
  expect(result.code).toBe(1);
  expect(result.data).toMatchObject({ complete: false, severity: [{ value: "Info", total: 17 }], error: { code: "DEADLINE_EXCEEDED" } });
  expect(result.requests).toHaveLength(2);
  expect(vi.getTimerCount()).toBe(0);
});

test("deadline budget stops normally with valid partial rows and a resumable cursor", async () => {
  vi.useFakeTimers();
  const pending = fixture().run(["asset", "list", "--all"], [{ body: page([asset], 2) }, "hang"]);
  await vi.advanceTimersByTimeAsync(20000);
  const result = await pending;
  expect(result.code).toBe(0);
  expect(result.data).toMatchObject({ count: 1, complete: false, reason: "DEADLINE_EXCEEDED", cursor: expect.any(String) });
  expect(vi.getTimerCount()).toBe(0);
});

test("unknown totals remain unknown after the last short page", async () => {
  const result = await fixture().run(["finding", "list"], [{ body: { data: [finding] } }]);
  expect(result.data).toMatchObject({ total: null, complete: true, count: 1 });
});

test("upstream secrets are redacted before any selected extra property is rendered", async () => {
  const result = await fixture().run(["asset", "list", "--fields", "id,metadata"], [{ body: page([{ id: "asset-1",
    extra_properties: { metadata: { password: "synthetic-password", notes: syntheticKeys.secretKey } } }], 1) }]);
  expect(result.code).toBe(0);
  expect(result.stdout).not.toContain("synthetic-password");
  expect(result.stdout).not.toContain(syntheticKeys.secretKey);
});

test("software list --all paginates past 1000 rows when distinct-software total is smaller than row count", async () => {
  const softwareRow = (index: number) => ({
    application: `app-${index % 642}`,
    publisher: "Example Publisher",
    extra_properties: { version: `1.0.${index}` },
  });
  const result = await fixture().run(["software", "list", "--all"], [
    { body: page(Array.from({ length: 1000 }, (_, index) => softwareRow(index)), 642, 0) },
    { body: page(Array.from({ length: 20 }, (_, index) => softwareRow(1000 + index)), 642, 1000) },
  ]);
  expect(result.code).toBe(0);
  expect(result.data).toMatchObject({ count: 1020, total: 642, complete: true });
  expect(result.data).not.toHaveProperty("cursor");
  expect(result.requests.map((request) => new URL(request.url).searchParams.get("offset"))).toEqual(["0", "1000"]);
});

test("software list --all paginates past 1000 rows when distinct-software total equals the first page size", async () => {
  const softwareRow = (index: number) => ({
    application: `app-${index % 1000}`,
    publisher: "Example Publisher",
    extra_properties: { version: `2.0.${index}` },
  });
  const result = await fixture().run(["software", "list", "--all"], [
    { body: page(Array.from({ length: 1000 }, (_, index) => softwareRow(index)), 1000, 0) },
    { body: page(Array.from({ length: 15 }, (_, index) => softwareRow(1000 + index)), 1000, 1000) },
  ]);
  expect(result.code).toBe(0);
  expect(result.data).toMatchObject({ count: 1015, total: 1000, complete: true });
  expect(result.data).not.toHaveProperty("cursor");
  expect(result.requests.map((request) => new URL(request.url).searchParams.get("offset"))).toEqual(["0", "1000"]);
});

test("software list --all stops at the 10000-row budget with complete false and a valid resume cursor when total is smaller than row count", async () => {
  const f = fixture();
  const softwareRow = (index: number) => ({
    application: `app-${index % 642}`,
    publisher: "Example Publisher",
    extra_properties: { version: `3.0.${index}` },
  });
  const first = await f.run(["software", "list", "--all", "--fields", "name"], Array.from({ length: 10 }, (_, pageIndex) => ({
    body: page(Array.from({ length: 1000 }, (_, index) => softwareRow(pageIndex * 1000 + index)), 642, pageIndex * 1000),
  })));
  expect(first.code).toBe(0);
  expect(first.data).toMatchObject({ count: 10000, total: 642, complete: false, reason: "ROW_BUDGET_EXCEEDED", cursor: expect.any(String) });
  expect(first.requests).toHaveLength(10);
  const resumed = await f.run(["software", "list", "--all", "--fields", "name", "--cursor", String(first.data.cursor)], [
    { body: page(Array.from({ length: 25 }, (_, index) => softwareRow(10000 + index)), 642, 10000) },
  ]);
  expect(resumed.code).toBe(0);
  expect(resumed.data).toMatchObject({ count: 25, total: 642, complete: true });
  expect(resumed.data).not.toHaveProperty("cursor");
  expect(new URL(resumed.requests[0]!.url).searchParams.get("offset")).toBe("10000");
}, 15000);

test("software list --all completes after an empty follow-up page on an exact 1000-row boundary", async () => {
  const result = await fixture().run(["software", "list", "--all", "--fields", "name"], [
    { body: page(Array.from({ length: 1000 }, (_, index) => ({ application: `app-${index}`, publisher: "Example" })), 642, 0) },
    { body: page([], 642, 1000) },
  ]);
  expect(result.code).toBe(0);
  expect(result.data).toMatchObject({ count: 1000, total: 642, complete: true });
  expect(result.data).not.toHaveProperty("cursor");
  expect(result.requests.map((request) => new URL(request.url).searchParams.get("offset"))).toEqual(["0", "1000"]);
});

test("software list --all respects a smaller server page cap and resumes after request budget exhaustion", async () => {
  const f = fixture();
  const cappedPage = (count: number, offset: number) => ({
    data: Array.from({ length: count }, (_, index) => ({ application: `app-${offset + index}`, publisher: "Example" })),
    pagination: { offset, limit: 200, total: 150 },
  });
  const first = await f.run(["software", "list", "--all", "--fields", "name"],
    Array.from({ length: 20 }, (_, pageIndex) => ({ body: cappedPage(200, pageIndex * 200) })));
  expect(first.code).toBe(0);
  expect(first.data).toMatchObject({ count: 4000, total: 150, complete: false, reason: "REQUEST_BUDGET_EXCEEDED", cursor: expect.any(String) });
  expect(first.requests).toHaveLength(20);
  const resumed = await f.run(["software", "list", "--all", "--fields", "name", "--cursor", String(first.data.cursor)], [
    { body: cappedPage(50, 4000) },
  ]);
  expect(resumed.code).toBe(0);
  expect(resumed.data).toMatchObject({ count: 50, total: 150, complete: true });
  expect(resumed.data).not.toHaveProperty("cursor");
  expect(new URL(resumed.requests[0]!.url).searchParams.get("offset")).toBe("4000");
});
