import { decode } from "@toon-format/toon";
import { afterEach, expect, test, vi } from "vitest";
import { main } from "../src/cli.js";
import { catalogue, transportBindings } from "../src/catalogue.js";
import { fakeTransport, syntheticKeys, type Reply } from "./support/fake-tenable.js";
import { localFixture } from "./support/local-cli.js";

const fixtures: ReturnType<typeof localFixture>[] = [];
afterEach(() => { fixtures.splice(0).forEach((fixture) => fixture.cleanup()); vi.useRealTimers(); });
function setup(replies: (Reply | "hang")[] = [], configured = true) {
  const fixture = localFixture();
  fixtures.push(fixture);
  if (configured) Object.assign(fixture.env, { TENABLE_AXI_ACCESS_KEY: syntheticKeys.accessKey, TENABLE_AXI_SECRET_KEY: syntheticKeys.secretKey });
  const fake = fakeTransport(replies, transportBindings);
  async function cli(args: string[]) {
    let stdout = "";
    const previous = process.exitCode;
    process.exitCode = 0;
    try {
      await main(args, { credentials: { home: fixture.home, env: fixture.env }, transportFactory: () => fake.transport,
        stdout: { write: (chunk) => { stdout += chunk; } } });
      return { code: process.exitCode, data: decode(stdout) as Record<string, unknown>, stdout };
    } finally { process.exitCode = previous; }
  }
  return { ...fixture, ...fake, cli };
}
const card = (id: string, score = 42) => ({ id, name: `Card ${id}`, ces_score: { score } });

test.each([[], ["card", "list"], ["tag", "list"], ["asset", "list"], ["auth", "status"]])("unknown flags prevent configured service calls: %j", async (...args) => {
  const fixture = setup();
  const result = await fixture.cli([...args, "--axi-review-unknown"]);
  expect(result).toMatchObject({ code: 2, data: { error: { code: "VALIDATION_ERROR", message: expect.stringContaining("--axi-review-unknown") },
    help: expect.arrayContaining([expect.stringContaining(`Valid flags for ${args.join(" ") || "home"}:`)]) } });
  expect(fixture.requests).toHaveLength(0);
});

test("an unknown top-level command names every command group without service calls", async () => {
  const fixture = setup();
  const result = await fixture.cli(["axi-review-unknown"]);
  const groups = [...new Set(Object.keys(catalogue).map((name) => name.split(" ")[0]))];
  expect(result).toMatchObject({ code: 2, data: { error: { code: "VALIDATION_ERROR" } } });
  expect(result.data.help).toEqual([`Valid commands: ${groups.join(", ")}; run tenable-axi --help`]);
  expect(groups).toEqual(expect.arrayContaining(["asset", "export", "raw", "setup", "initiative"]));
  expect(fixture.requests).toHaveLength(0);
});

test("configured home requests five cards once and reports the upstream total", async () => {
  const fixture = setup([{ body: { data: [card("1"), card("2"), card("3"), card("4"), card("5")], pagination: { total_record_count: 60 } } }]);
  const result = await fixture.cli([]);
  expect(result.code).toBe(0);
  expect(result.data).toMatchObject({ profile: "env", origin: "https://cloud.tenable.com", readOnly: false, count: 5, total: 60, complete: false });
  expect(result.data.cards).toHaveLength(5);
  expect(result.data.bin).toBe(process.argv[1]);
  expect(fixture.requests.map((request) => request.url)).toEqual(["https://cloud.tenable.com/api/v1/t1/exposure-view/cards?limit=5&offset=0"]);
});

test("unconfigured home explains setup without HTTP", async () => {
  const fixture = setup([], false);
  const result = await fixture.cli(["home"]);
  expect(result.code).toBe(0);
  expect(result.data).toMatchObject({ status: "not configured", help: expect.arrayContaining([expect.stringContaining("SecretRefs")]) });
  expect(result.data.bin).toBe(process.argv[1]);
  expect(fixture.requests).toHaveLength(0);
});

test.each([[], ["home"]])("home omits the config path from continuation and full-text help: %j", async (...args) => {
  const fixture = setup([{ body: { data: [{ ...card("1"), name: "x".repeat(1200) }], pagination: { total_record_count: 2 } } }]);
  fixture.config();
  const result = await fixture.cli([...args, "--config", fixture.path]);
  expect(result).toMatchObject({ code: 0, data: { complete: false, help: expect.arrayContaining([
    expect.stringContaining("<config>"), expect.stringContaining("--cursor"), expect.stringContaining("--full"),
  ]) } });
  expect(result.stdout).not.toContain(fixture.path);
});

test("hook context reads profile posture without resolving unavailable secrets or HTTP", async () => {
  const fixture = setup([], false);
  fixture.config({ example: { writes: { allowWrites: true, operations: ["tags-create-tag-value"] } } });
  const result = await fixture.cli(["hook"]);
  expect(result).toMatchObject({ code: 0, data: { profile: "example", readOnly: false } });
  expect(fixture.requests).toHaveLength(0);
});

const doctorReplies = [
  { body: { data: [] } }, { body: { data: [] } }, { body: { data: [] } },
  { body: { data: [] } }, { body: { data: [] } }, { body: { initiatives: [] } },
  { body: { exports: [] } }, { body: { items: [] } },
];

test("doctor checks every module with one minimum-size read", async () => {
  const fixture = setup([...doctorReplies]);
  const result = await fixture.cli(["doctor"]);
  expect(result).toMatchObject({ code: 0, data: { status: "ok", checks: [
    { module: "assets", status: "ok" }, { module: "findings", status: "ok" }, { module: "software", status: "ok" },
    { module: "attack-paths", status: "ok" }, { module: "attack-techniques", status: "ok" },
    { module: "initiatives", status: "ok" }, { module: "export-jobs", status: "ok" }, { module: "connector-logs", status: "ok" },
  ] } });
  expect(fixture.requests.map((request) => new URL(request.url).pathname + new URL(request.url).search)).toEqual([
    "/api/v1/t1/inventory/assets/search?offset=0&limit=1", "/api/v1/t1/inventory/findings/search?offset=0&limit=1",
    "/api/v1/t1/inventory/software/search?offset=0&limit=1",
    "/api/v1/t1/apa/top-attack-paths/search?offset=0&limit=100&exclude_resolved=true&run_ai_summarization=false",
    "/api/v1/t1/apa/top-attack-techniques/search?offset=0&limit=100&exclude_resolved=true",
    "/exposure-response/initiatives", "/api/v1/t1/inventory/export/assets/status?limit=1", "/api/v1/t1/connectors/logs",
  ]);
});

test.each([[401, "AUTH_REQUIRED", "error"], [403, "PERMISSION_DENIED", "permission-denied"]])("doctor reports HTTP %i per module and continues", async (status, code, state) => {
  const fixture = setup([doctorReplies[0]!, { status, body: { message: "Denied" } }, ...doctorReplies.slice(2)]);
  const result = await fixture.cli(["doctor"]);
  expect(result).toMatchObject({ code: 1, data: { status: "error", checks: [
    { module: "assets", status: "ok" }, { module: "findings", status: state,
      error: { code, operation: "inventory-findings-search", status }, privilege: expect.stringContaining("EXPOSURE_MANAGEMENT.INVENTORY.INVENTORY.READ") },
    ...["software", "attack-paths", "attack-techniques", "initiatives", "export-jobs", "connector-logs"].map((module) => ({ module, status: "ok" })),
  ] } });
  expect(fixture.requests).toHaveLength(8);
});

test.each([429, 503])("doctor never retries HTTP %i", async (status) => {
  vi.useFakeTimers();
  const fixture = setup([{ status, body: { message: "Try later" } }, ...doctorReplies.slice(1)]);
  const pending = fixture.cli(["doctor"]);
  await vi.runAllTimersAsync();
  expect(await pending).toMatchObject({ code: 1, data: { checks: expect.arrayContaining([
    { module: "assets", operation: "inventory-assets-search", status: "error", privilege: expect.any(String), error: expect.objectContaining({ code: status === 429 ? "RATE_LIMITED" : "REQUEST_FAILED" }) },
  ]) } });
  expect(fixture.requests).toHaveLength(8);
});

test("doctor keeps the shared deadline when a module hangs", async () => {
  vi.useFakeTimers();
  const fixture = setup([doctorReplies[0]!, "hang"]);
  const pending = fixture.cli(["doctor"]);
  await vi.advanceTimersByTimeAsync(20000);
  const result = await pending;
  expect(result).toMatchObject({ code: 1, data: { checks: expect.arrayContaining([
    expect.objectContaining({ module: "assets", status: "ok" }),
    expect.objectContaining({ module: "findings", status: "error", error: expect.objectContaining({ code: "DEADLINE_EXCEEDED" }) }),
    expect.objectContaining({ module: "connector-logs", status: "error", error: expect.objectContaining({ code: "DEADLINE_EXCEEDED" }) }),
  ]) } });
  expect(fixture.requests).toHaveLength(2);
  expect(vi.getTimerCount()).toBe(0);
});

test("card list caps wire pages at 25 and resumes a scoped output window", async () => {
  const fixture = setup([{ body: { data: [card("1"), card("2")], pagination: { total_record_count: 3 } } }, { body: { data: [card("3")], pagination: { total_record_count: 3 } } }]);
  const first = await fixture.cli(["card", "list", "--global", "false", "--query", "Card", "--sorting-order", "desc", "--limit", "2"]);
  expect(first.data).toMatchObject({ count: 2, total: 3, complete: false });
  const second = await fixture.cli(["card", "list", "--global", "false", "--query", "Card", "--sorting-order", "desc", "--limit", "100", "--cursor", String(first.data.cursor)]);
  expect(second).toMatchObject({ code: 0, data: { cards: [{ id: "3", name: "Card 3", score: 42 }], count: 1, complete: true } });
  expect(new URL(fixture.requests[1]!.url).searchParams.get("limit")).toBe("25");
  expect(new URL(fixture.requests[1]!.url).searchParams.get("offset")).toBe("2");
});

test("card cursor refuses changed search scope before HTTP", async () => {
  const fixture = setup([{ body: { data: [card("1")], pagination: { total_record_count: 2 } } }]);
  const first = await fixture.cli(["card", "list", "--limit", "1"]);
  const result = await fixture.cli(["card", "list", "--query", "changed", "--cursor", String(first.data.cursor)]);
  expect(result).toMatchObject({ code: 2, data: { error: { code: "VALIDATION_ERROR", message: expect.stringContaining("Cursor does not match") } } });
  expect(fixture.requests).toHaveLength(1);
});

test("card list buffers an oversized upstream window and resumes without loss or duplication", async () => {
  const fixture = setup([{ body: { data: [card("1"), card("2"), card("3")], pagination: { total_record_count: 4 } } },
    { body: { data: [card("4")], pagination: { total_record_count: 4 } } }]);
  const first = await fixture.cli(["card", "list", "--limit", "1"]);
  expect(first).toMatchObject({ code: 0, data: { cards: [{ id: "1", name: "Card 1", score: 42 }], count: 1, total: 4, complete: false, cursor: expect.any(String) } });
  const second = await fixture.cli(["card", "list", "--limit", "1", "--cursor", String(first.data.cursor)]);
  expect(second).toMatchObject({ code: 0, data: { cards: [{ id: "2", name: "Card 2", score: 42 }], count: 1, total: 4, complete: false } });
  expect(fixture.requests).toHaveLength(1);
  const last = await fixture.cli(["card", "list", "--limit", "2", "--cursor", String(second.data.cursor)]);
  expect(last).toMatchObject({ code: 0, data: { cards: [{ id: "3", name: "Card 3", score: 42 }, { id: "4", name: "Card 4", score: 42 }], count: 2, total: 4, complete: true } });
  expect(new URL(fixture.requests[1]!.url).searchParams.get("offset")).toBe("3");
});

test("card list completes only after the final buffered card is emitted", async () => {
  const fixture = setup([{ body: { data: [card("1"), card("2"), card("3")], pagination: { total_record_count: 3 } } }]);
  const first = await fixture.cli(["card", "list", "--limit", "1"]);
  expect(first).toMatchObject({ code: 0, data: { count: 1, complete: false } });
  const last = await fixture.cli(["card", "list", "--limit", "2", "--cursor", String(first.data.cursor)]);
  expect(last).toMatchObject({ code: 0, data: { cards: [{ id: "2", name: "Card 2", score: 42 }, { id: "3", name: "Card 3", score: 42 }], count: 2, total: 3, complete: true } });
  expect(last.data).not.toHaveProperty("cursor");
  expect(fixture.requests).toHaveLength(1);
});

test.each([
  { data: Array.from({ length: 26 }, (_, index) => card(String(index))) },
  { data: [card("1"), { id: "2", name: "Missing score" }] },
  { data: [card("1"), { ...card("2"), name: "x".repeat(64 * 1024) }] },
])("card list rejects unsafe overflow before emitting a partial window: %j", async (body) => {
  const fixture = setup([{ body }]);
  const result = await fixture.cli(["card", "list", "--limit", "1"]);
  expect(result).toMatchObject({ code: 1, data: { error: { code: "RESPONSE_INVALID" } } });
  expect(result.data).not.toHaveProperty("cards");
});

test("card continuation redacts buffered secrets before encoding and rendering", async () => {
  const fixture = setup([{ body: { data: [card("1"), { ...card("2"), name: syntheticKeys.accessKey, token: "synthetic-buffer-token" }], pagination: { total_record_count: 2 } } }]);
  const first = await fixture.cli(["card", "list", "--limit", "1"]);
  expect(first.code).toBe(0);
  const cursor = Buffer.from(String(first.data.cursor), "base64url").toString("utf8");
  expect(cursor).not.toContain(syntheticKeys.accessKey);
  expect(cursor).not.toContain("synthetic-buffer-token");
  const last = await fixture.cli(["card", "list", "--limit", "1", "--cursor", String(first.data.cursor)]);
  expect(last).toMatchObject({ code: 0, data: { count: 1, complete: true } });
  expect(last.stdout).not.toContain(syntheticKeys.accessKey);
});

test("card details map total score and trend/SLA selectors without losing zero", async () => {
  const fixture = setup([{ body: { id: "example", name: "Example", ces_scores: { total: { score: 0 } }, ces_trend: [], exposure_classes_details: {} } }]);
  const result = await fixture.cli(["card", "show", "--id", "example", "--trend-start-date", "2026-01-01T00:00:00Z", "--trend-end-date", "2026-01-31T00:00:00Z", "--sla-breakdown-filter", "NON_REMEDIATED", "--include-trend-events", "true"]);
  expect(result).toMatchObject({ code: 0, data: { card: { id: "example", score: 0, ces_trend: [], exposure_classes_details: {} } } });
  const url = new URL(fixture.requests[0]!.url);
  expect(url.pathname).toBe("/api/v1/t1/exposure-view/cards/example");
  expect(Object.fromEntries(url.searchParams)).toMatchObject({ trend_start_date: "2026-01-01T00:00:00Z", trend_end_date: "2026-01-31T00:00:00Z", sla_breakdown_filter: "NON_REMEDIATED", include_trend_events: "true" });
});

test("tag search requests category and selected extra properties with documented filters", async () => {
  const fixture = setup([{ body: { data: [{ id: "tag-1", name: "Production", extra_properties: { tag_category_name: "Environment", aes_average: 147 } }], pagination: { total: 1 } } }]);
  const result = await fixture.cli(["tag", "list", "--query", "Production", "--filter", 'asset_count >= ["1"]', "--fields", "id,category,value,aes_average"]);
  expect(result).toMatchObject({ code: 0, data: { tags: [{ id: "tag-1", category: "Environment", value: "Production", aes_average: 147 }], total: 1, complete: true } });
  const request = fixture.requests[0]!;
  expect(request.init.method).toBe("POST");
  expect(JSON.parse(String(request.init.body))).toEqual({ query: { mode: "simple", text: "Production" }, filters: [{ property: "asset_count", operator: ">=", value: ["1"] }] });
  expect(new URL(request.url).searchParams.get("extra_properties")).toBe("tag_category_name,aes_average");
});

test("tag extra properties without selected fields are projected instead of silently dropped", async () => {
  const fixture = setup([{ body: { data: [{ id: "tag-1", name: "Production", extra_properties: { tag_category_name: "Environment", last_updated: "2026-01-01" } }], pagination: { total: 1 } } }]);
  const result = await fixture.cli(["tag", "list", "--extra-properties", "last_updated"]);
  expect(result).toMatchObject({ code: 0, data: { tags: [{ id: "tag-1", category: "Environment", value: "Production", last_updated: "2026-01-01" }], total: 1, complete: true } });
  expect(new URL(fixture.requests[0]!.url).searchParams.get("extra_properties")).toContain("last_updated");
});

test.each(["id", "id,category", "id,tag_category_name"])("explicit category extra is projected with fields %s", async (fields) => {
  const fixture = setup([{ body: { data: [{ id: "tag-1", name: "Production", extra_properties: { tag_category_name: "Environment" } }], pagination: { total: 1 } } }]);
  const result = await fixture.cli(["tag", "list", "--fields", fields, "--extra-properties", "tag_category_name"]);
  expect(result).toMatchObject({ code: 0, data: { tags: [{ id: "tag-1", category: "Environment" }], complete: true } });
  expect(new URL(fixture.requests[0]!.url).searchParams.get("extra_properties")).toBe("tag_category_name");
});

test("tag properties projects discovery names and truncates long descriptions with an escape hatch", async () => {
  const fixture = setup([{ body: { data: [{ key: "tag_name", operators: ["contains"], description: "x".repeat(1200) }] } }]);
  const result = await fixture.cli(["tag", "properties", "--fields", "property,operators,description"]);
  expect(result).toMatchObject({ code: 0, data: { properties: [{ property: "tag_name", operators: ["contains"], description: { text: "x".repeat(1000), length: 1200 } }], count: 1, complete: true, help: expect.arrayContaining([expect.stringContaining("--full")]) } });
});

test("card details redact sensitive upstream content before rendering it", async () => {
  const fixture = setup([{ body: { id: "example", name: syntheticKeys.accessKey, ces_scores: { total: { score: 1 } }, exposure_classes_details: { CLOUD: { token: "synthetic-upstream-token", note: "AccountKey=synthetic-storage-key;" } } } }]);
  const result = await fixture.cli(["card", "show", "--id", "example"]);
  expect(result.code).toBe(0);
  expect(result.stdout).not.toContain(syntheticKeys.accessKey);
  expect(result.stdout).not.toContain("synthetic-upstream-token");
  expect(result.stdout).not.toContain("synthetic-storage-key");
});

test("empty cards state success without inventing a total", async () => {
  const fixture = setup([{ body: { data: [] } }]);
  const result = await fixture.cli(["card", "list"]);
  expect(result).toMatchObject({ code: 0, data: { cards: [], count: 0, complete: true, message: "0 cards matched the selected filters" } });
  expect(result.data).not.toHaveProperty("total");
});

test("a malformed selected card field is rejected rather than rendered as plausible data", async () => {
  const fixture = setup([{ body: { data: [{ ...card("1"), sla_percentage: "unavailable" }], pagination: { total_record_count: 1 } } }]);
  const result = await fixture.cli(["card", "list", "--fields", "id,sla_percentage"]);
  expect(result).toMatchObject({ code: 1, data: { error: { code: "RESPONSE_INVALID", message: "Response has an invalid sla_percentage field" } } });
  expect(result.data).not.toHaveProperty("cards");
});

test.each([{ status: 403, body: { message: "No access" } }, { body: { data: [{ id: "missing-score", name: "Invalid" }] } }, { body: { unexpected: [] } }])("denied or malformed cards cannot become an empty success: %j", async (reply) => {
  const fixture = setup([reply]);
  const result = await fixture.cli(["card", "list"]);
  expect(result.code).toBe(1);
  expect(result.data).toHaveProperty("error");
  expect(result.data).not.toHaveProperty("cards");
});

test("a failed later card page retains valid rows with a failing exit", async () => {
  const fixture = setup([{ body: { data: [card("1")], pagination: { total_record_count: 2 } } }, { status: 403, body: { message: "Denied" } }]);
  const result = await fixture.cli(["card", "list"]);
  expect(result).toMatchObject({ code: 1, data: { cards: [{ id: "1", name: "Card 1", score: 42 }], complete: false, error: { code: "PERMISSION_DENIED" }, cursor: expect.any(String) } });
});

test("a repeated card page stops without emitting duplicate results", async () => {
  const fixture = setup([{ body: { data: [card("1")] } }, { body: { data: [card("1")] } }]);
  const result = await fixture.cli(["card", "list"]);
  expect(result).toMatchObject({ code: 1, data: { count: 1, complete: false, error: { code: "CONTINUATION_REPEATED" } } });
  expect(fixture.requests).toHaveLength(2);
});

test.each([["card", "list", "--global", "yes"], ["card", "show", "--id", "../escape"], ["card", "show", "--id", "x", "--trend-start-date", "2026-01-01T00:00:00Z"], ["tag", "list", "--filter", 'asset_count >= 1'], ["card", "list", "--all", "--limit", "5"], ["doctor", "--unknown"]])("invalid invocation fails before credentials or HTTP: %j", async (...args) => {
  const fixture = setup([], false);
  const result = await fixture.cli(args);
  expect(result).toMatchObject({ code: 2, data: { error: { code: "VALIDATION_ERROR" } } });
  expect(fixture.requests).toHaveLength(0);
});

test("tag list --all paginates past 1000 rows when upstream total is smaller than row count", async () => {
  const makeTags = (start: number, count: number) => Array.from({ length: count }, (_, index) => ({
    id: `tag-${start + index}`,
    name: `Value ${start + index}`,
    extra_properties: { tag_category_name: "Env" },
  }));
  const fixture = setup([
    { body: { data: makeTags(0, 1000), pagination: { offset: 0, limit: 1000, total: 642 } } },
    { body: { data: makeTags(1000, 20), pagination: { offset: 1000, limit: 1000, total: 642 } } },
  ]);
  const result = await fixture.cli(["tag", "list", "--all"]);
  expect(result.code).toBe(0);
  expect(result.data).toMatchObject({ count: 1020, total: 642, complete: true });
  expect(result.data).not.toHaveProperty("cursor");
  expect(fixture.requests.map((request) => new URL(request.url).searchParams.get("offset"))).toEqual(["0", "1000"]);
});

test("tag list --all caps at 10000 rows with ROW_BUDGET_EXCEEDED and resumes past total when total is smaller than row count", async () => {
  const makeTags = (start: number, count: number) => Array.from({ length: count }, (_, index) => ({
    id: `tag-${start + index}`,
    name: `Value ${start + index}`,
  }));
  const fixture = setup([
    ...Array.from({ length: 10 }, (_, pageIndex) => ({
      body: { data: makeTags(pageIndex * 1000, 1000), pagination: { offset: pageIndex * 1000, limit: 1000, total: 642 } },
    })),
    { body: { data: makeTags(10000, 10), pagination: { offset: 10000, limit: 1000, total: 642 } } },
  ]);
  const first = await fixture.cli(["tag", "list", "--all", "--fields", "id"]);
  expect(first.code).toBe(0);
  expect(first.data).toMatchObject({ count: 10000, total: 642, complete: false, reason: "ROW_BUDGET_EXCEEDED", cursor: expect.any(String) });
  const resumed = await fixture.cli(["tag", "list", "--all", "--fields", "id", "--cursor", String(first.data.cursor)]);
  expect(resumed.code).toBe(0);
  expect(resumed.data).toMatchObject({ count: 10, total: 642, complete: true });
  expect(resumed.data).not.toHaveProperty("cursor");
  expect(new URL(fixture.requests[10]!.url).searchParams.get("offset")).toBe("10000");
}, 15000);
