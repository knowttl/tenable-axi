import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const skippedDirectories = new Set([".git", "node_modules", "testdata"]);
const nonNegotiableTitles = [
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
const maxBytes = 4096;
const maxLines = 25;

const countLines = (text: string): number => (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n").length;
const bufferWithinBudget = (raw: Buffer): boolean => raw.length < maxBytes && countLines(raw.toString("utf8")) < maxLines;
const fileWithinBudget = (path: string): boolean => bufferWithinBudget(readFileSync(path));
const containsTestsFirst = (text: string): boolean => text.toLowerCase().includes("tests are never required first");
const countContained = (text: string, phrases: string[]): number => phrases.filter((phrase) => text.includes(phrase)).length;
const pastedBstackText = (text: string): boolean =>
  countContained(text, nonNegotiableTitles) >= 2 || countContained(text, testQualityRules) >= 2 || text.includes(canonicalMarker);

const findAgentsFiles = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return skippedDirectories.has(entry.name) ? [] : findAgentsFiles(join(directory, entry.name));
    return entry.name === "AGENTS.md" ? [join(directory, entry.name)] : [];
  });

const read = (path: string): string => readFileSync(join(repoRoot, path), "utf8");
const rootAgents = (): string => read("AGENTS.md");

describe("AGENTS.md budget", () => {
  it("passes a file of 4095 bytes", () => {
    expect(bufferWithinBudget(Buffer.from("a".repeat(4095)))).toBe(true);
  });

  it("fails a file of 4096 bytes", () => {
    expect(bufferWithinBudget(Buffer.from("a".repeat(4096)))).toBe(false);
  });

  it("passes a file of 24 lines", () => {
    expect(bufferWithinBudget(Buffer.from("a\n".repeat(24)))).toBe(true);
  });

  it("fails a file of 25 lines", () => {
    expect(bufferWithinBudget(Buffer.from("a\n".repeat(25)))).toBe(false);
  });

  it("fails a file padded with trailing blank lines to 25 lines", () => {
    expect(bufferWithinBudget(Buffer.from(`${"a\n".repeat(21)}${"\n".repeat(4)}`))).toBe(false);
  });

  it("keeps the root AGENTS.md within the byte and line budget", () => {
    expect(fileWithinBudget(join(repoRoot, "AGENTS.md"))).toBe(true);
  });

  it("passes a file of 4095 raw bytes that are not valid UTF-8", () => {
    expect(bufferWithinBudget(Buffer.alloc(4095, 0xff))).toBe(true);
  });

  it("fails a file of 4096 raw bytes of non-ASCII content", () => {
    expect(bufferWithinBudget(Buffer.from("\u00e9".repeat(2048)))).toBe(false);
  });

  it("fails a 25-line AGENTS.md read from disk", () => {
    const directory = mkdtempSync(join(tmpdir(), "tenable-axi-budget-"));
    try {
      writeFileSync(join(directory, "AGENTS.md"), "a\n".repeat(25));
      expect(fileWithinBudget(join(directory, "AGENTS.md"))).toBe(false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("pasted bstack text", () => {
  it("fails pasted test-quality rules that carry no HTML comment", () => {
    expect(pastedBstackText("Write and review every test against these rules.\nTrust upstream invariants: do not test states that types, schemas or database constraints already rule out.\n")).toBe(true);
  });

  it.each([
    ["Assert outcomes from an agreed source", "Mock only true external boundaries"],
    ["Test through the public interface: no private helpers", "Every assertion must be able to fail when the behaviour breaks"],
  ])("fails the pasted test-quality sentences %s and %s", (first, second) => {
    expect(pastedBstackText(`${first}\n${second}\n`)).toBe(true);
  });

  it.each([
    ["Audit before editing.", "Enforce the constraint ladder."],
    ["Prove checks before trusting them.", "Verify real behaviour."],
    ["Match ceremony to stakes.", "Derive the design from observable contracts."],
  ])("fails the pasted Non-negotiable lines %s and %s", (first, second) => {
    expect(pastedBstackText(`1. **${first}** Text.\n2. **${second}** Text.\n`)).toBe(true);
  });

  it("fails the BEGIN canonical test-quality rules marker", () => {
    expect(pastedBstackText("<!-- BEGIN canonical test-quality rules -->\n")).toBe(true);
  });

  it("passes one Non-negotiable title and one test-quality sentence", () => {
    expect(pastedBstackText("Audit before editing.\nWrite and review every test against these rules.\n")).toBe(false);
  });

  it.each([
    "Read the canonical test-quality rules in the verification skill.",
    "**Test quality.** See docs/testing.md.",
    "Follow the bstack Non-negotiables in /bstack-mode.",
  ])("passes the pointer line %s", (line) => {
    expect(pastedBstackText(`${line}\n`)).toBe(false);
  });

  it("passes the three pointer lines together", () => {
    expect(pastedBstackText("Read the canonical test-quality rules in the verification skill.\n**Test quality.** See docs/testing.md.\nFollow the bstack Non-negotiables in /bstack-mode.\n")).toBe(false);
  });

  it("keeps every AGENTS.md in the repo free of pasted bstack text", () => {
    const files = findAgentsFiles(repoRoot);
    expect(files.length).toBeGreaterThan(0);
    const pasted = files.filter((file) => pastedBstackText(readFileSync(file, "utf8"))).map((file) => relative(repoRoot, file));
    expect(pasted, `pasted bstack text in: ${pasted.join(", ")}`).toEqual([]);
  });
});

describe("AGENTS.md pointers", () => {
  it("points to the verification skill for test quality", () => {
    expect(rootAgents()).toContain("Read the canonical test-quality rules in the verification skill.");
  });

  it("points to the bstack Non-negotiables in bstack-mode", () => {
    expect(rootAgents()).toContain("Follow the bstack Non-negotiables in /bstack-mode.");
  });

  it("points to the change recipe and tests contract", () => {
    expect(rootAgents()).toContain("docs/design.md#change-recipe-and-tests");
  });

  it("states that each test names one behaviour in the design change recipe", () => {
    const recipe = read("docs/design.md").split("## Change recipe and tests")[1]?.split("\n## ")[0] ?? "";
    expect(recipe).toContain("Each test names one behaviour");
  });
});

describe("forbidden lines", () => {
  it("keeps AGENTS.md free of the line Tests are never required first", () => {
    expect(rootAgents()).not.toContain("Tests are never required first");
  });

  it("fails a lowercase tests-first line", () => {
    expect(containsTestsFirst("tests are never required first\n")).toBe(true);
  });

  it("fails an uppercase tests-first line", () => {
    expect(containsTestsFirst("TESTS ARE NEVER REQUIRED FIRST\n")).toBe(true);
  });

  it("passes text without the tests-first line", () => {
    expect(containsTestsFirst("Each test names one behaviour.\n")).toBe(false);
  });

  it("keeps AGENTS.md free of the tests-first line in any casing", () => {
    expect(containsTestsFirst(rootAgents())).toBe(false);
  });

  it("keeps .no-mistakes.yaml free of the line Never ask for a test to be written first", () => {
    expect(read(".no-mistakes.yaml")).not.toContain("Never ask for a test to be written first");
  });

  it("keeps .no-mistakes.yaml free of the line rule number", () => {
    expect(read(".no-mistakes.yaml")).not.toContain("rule number");
  });

  it("keeps .no-mistakes.yaml free of the line citing the Test quality rules in AGENTS.md", () => {
    expect(read(".no-mistakes.yaml")).not.toContain('"Test quality" rules in AGENTS.md');
  });

  it("keeps CONTRIBUTING.md free of the pointer to the removed AGENTS.md testing section", () => {
    expect(read("CONTRIBUTING.md")).not.toContain("AGENTS.md#testing");
  });

  it("keeps docs/design.md free of the pointer to the removed AGENTS.md testing section", () => {
    expect(read("docs/design.md")).not.toContain("AGENTS.md#testing");
  });
});
