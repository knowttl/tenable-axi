import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const skippedDirectories = new Set([".git", "node_modules", "testdata"]);
const nonNegotiables = [
  "Audit before editing.",
  "Enforce the constraint ladder.",
  "Prove checks before trusting them.",
  "Verify real behaviour.",
  "Match ceremony to stakes.",
  "Derive the design from observable contracts.",
];
const testQualityRules = [
  "Write and review every test against these rules.",
  "Trust upstream invariants: do not test states that types, schemas or database constraints already rule out.",
  "Assert outcomes from an agreed source",
  "Mock only true external boundaries",
  "Test through the public interface: no private helpers",
  "Every assertion must be able to fail when the behaviour breaks",
];
const canonicalMarker = "BEGIN canonical test-quality rules";

const lines = (text: string): string[] => (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
const pastedNonNegotiableCount = (text: string): number =>
  lines(text).filter((line) => nonNegotiables.some((phrase) => line.includes(phrase))).length;
const hasCanonicalMarker = (text: string): boolean => lines(text).some((line) => line.includes(canonicalMarker));
const pastedRuleSentenceCount = (text: string): number => testQualityRules.filter((rule) => text.includes(rule)).length;
const containsForbiddenTestsFirst = (text: string): boolean => text.toLowerCase().includes("tests are never required first");
const exceedsBudget = (text: string): boolean => lines(text).length >= 25 || Buffer.byteLength(text, "utf8") >= 4096;

const agentsViolations = (text: string): string[] =>
  [
    exceedsBudget(text) ? "budget" : "",
    pastedNonNegotiableCount(text) >= 2 ? "pasted Non-negotiables" : "",
    pastedRuleSentenceCount(text) >= 2 ? "pasted test-quality rules" : "",
    text.includes(canonicalMarker) ? "canonical marker" : "",
    containsForbiddenTestsFirst(text) ? "tests-first line" : "",
  ].filter((name) => name !== "");

const findAgentsFiles = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return skippedDirectories.has(entry.name) ? [] : findAgentsFiles(join(directory, entry.name));
    return entry.name === "AGENTS.md" ? [join(directory, entry.name)] : [];
  });

const read = (path: string): string => readFileSync(join(repoRoot, path), "utf8");

describe("AGENTS.md rules home", () => {
  it("rejects a file with two bstack Non-negotiables lines", () => {
    expect(pastedNonNegotiableCount("Audit before editing.\nEnforce the constraint ladder.\n")).toBe(2);
  });

  it("rejects a file containing the canonical test-quality marker line", () => {
    expect(hasCanonicalMarker("intro\n<!-- BEGIN canonical test-quality rules -->\n")).toBe(true);
  });

  it("rejects a file of exactly 4096 bytes and accepts one of 4095 bytes", () => {
    expect(exceedsBudget("a".repeat(4096))).toBe(true);
    expect(exceedsBudget("a".repeat(4095))).toBe(false);
  });

  it("rejects a file padded with trailing blank lines to 25 lines", () => {
    expect(exceedsBudget(`${"a\n".repeat(21)}${"\n".repeat(4)}`)).toBe(true);
    expect(exceedsBudget(`${"a\n".repeat(21)}${"\n".repeat(3)}`)).toBe(false);
  });

  it("rejects pasted test-quality rules that carry no HTML comment marker", () => {
    expect(pastedRuleSentenceCount(`${testQualityRules[0]}\n${testQualityRules[1]}\n`)).toBe(2);
    expect(pastedRuleSentenceCount(`${testQualityRules[0]}\n`)).toBe(1);
  });

  it("rejects a file containing the forbidden line Tests are never required first", () => {
    expect(containsForbiddenTestsFirst("Tests are never required first.\n")).toBe(true);
    expect(containsForbiddenTestsFirst("Each test names one behaviour.\n")).toBe(false);
  });

  it("rejects the forbidden tests-first line in lowercase and mixed case", () => {
    expect(containsForbiddenTestsFirst("tests are never required first\n")).toBe(true);
    expect(containsForbiddenTestsFirst("TESTS ARE NEVER REQUIRED FIRST\n")).toBe(true);
  });

  it("names every violated guard when a seeded conflict is checked", () => {
    const seeded = [
      "Audit before editing.",
      "Enforce the constraint ladder.",
      testQualityRules[0],
      testQualityRules[1],
      "<!-- BEGIN canonical test-quality rules -->",
      "tests are never required first",
      "x".repeat(4096),
    ].join("\n");
    expect(agentsViolations(seeded)).toEqual([
      "budget",
      "pasted Non-negotiables",
      "pasted test-quality rules",
      "canonical marker",
      "tests-first line",
    ]);
    expect(agentsViolations("**Test quality.** See docs/testing.md.\n")).toEqual([]);
  });

  it("rejects a file of 25 lines or more", () => {
    expect(exceedsBudget(`${"a\n".repeat(25)}`)).toBe(true);
  });

  it("rejects a file over 4096 bytes", () => {
    expect(exceedsBudget(`${"a".repeat(4097)}\n`)).toBe(true);
  });

  it("accepts a 24-line file with a trailing newline", () => {
    expect(exceedsBudget(`${"a\n".repeat(24)}`)).toBe(false);
  });

  it.each([
    "Read the canonical test-quality rules in the verification skill.",
    "**Test quality.** See docs/testing.md.",
    "Follow the bstack Non-negotiables in /bstack-mode.",
  ])("accepts the pointer line %s", (line) => {
    expect(pastedNonNegotiableCount(`${line}\n`)).toBe(0);
    expect(hasCanonicalMarker(`${line}\n`)).toBe(false);
    expect(exceedsBudget(`${line}\n`)).toBe(false);
    expect(pastedRuleSentenceCount(`${line}\n`)).toBe(0);
    expect(containsForbiddenTestsFirst(`${line}\n`)).toBe(false);
  });

  it("keeps every AGENTS.md in the repo free of two or more pasted Non-negotiables lines and the canonical marker", () => {
    const files = findAgentsFiles(repoRoot);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      expect(pastedNonNegotiableCount(text), relative(repoRoot, file)).toBeLessThan(2);
      expect(hasCanonicalMarker(text), relative(repoRoot, file)).toBe(false);
    }
  });

  it("keeps every AGENTS.md in the repo free of two or more pasted test-quality rule sentences", () => {
    for (const file of findAgentsFiles(repoRoot)) {
      expect(pastedRuleSentenceCount(readFileSync(file, "utf8")), relative(repoRoot, file)).toBeLessThan(2);
    }
  });

  it("keeps the root AGENTS.md free of the forbidden line Tests are never required first", () => {
    expect(containsForbiddenTestsFirst(read("AGENTS.md"))).toBe(false);
  });

  it("reports no violated guard for the root AGENTS.md", () => {
    expect(agentsViolations(read("AGENTS.md"))).toEqual([]);
  });

  it("keeps the root AGENTS.md under 25 lines and 4096 bytes", () => {
    expect(exceedsBudget(read("AGENTS.md"))).toBe(false);
  });
});

describe("related instructions", () => {
  it("review instructions do not cite removed AGENTS.md test rules or forbid failing-first tests", () => {
    const config = read(".no-mistakes.yaml");
    expect(config).not.toContain('"Test quality" rules in AGENTS.md');
    expect(config).not.toContain("rule number");
    expect(config).not.toContain("Never ask for a test to be written first");
  });

  it("design change recipe requires each test to name one behaviour", () => {
    const recipe = read("docs/design.md").split("## Change recipe and tests")[1]?.split("\n## ")[0] ?? "";
    expect(recipe).toMatch(/names one behaviou?r/);
  });
});
