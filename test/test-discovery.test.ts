import { readdirSync } from "node:fs";
import { join, matchesGlob, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import config from "../vitest.config.js";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const testRoot = join(repoRoot, "test");
const helperFolders = new Set(["support", "fixtures"]);
const testNamed = (file: string): boolean => [".test.", ".spec.", ".node."].some((marker) => file.split("/").pop()?.includes(marker));

const listFiles = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? listFiles(join(directory, entry.name)) : [join(directory, entry.name)]);

const discoveryProblems = (files: string[], include: string[]): string[] =>
  files.flatMap((file) => {
    if (!testNamed(file)) return [];
    const inHelper = file.split("/").slice(0, -1).some((part) => helperFolders.has(part));
    if (inHelper) return [`${file} is named like a test inside a helper folder`];
    return include.some((glob) => matchesGlob(file, glob)) ? [] : [`${file} does not match the discovery pattern`];
  });

const include = config.test?.include ?? [];

describe("test discovery guard", () => {
  it("fails a test file outside helper folders that the include does not match", () => {
    expect(discoveryProblems(["test/scratch.node.ts"], include)).toEqual(["test/scratch.node.ts does not match the discovery pattern"]);
  });

  it("fails a test-named file inside test/support", () => {
    expect(discoveryProblems(["test/support/scratch.node.ts"], include)).toEqual(["test/support/scratch.node.ts is named like a test inside a helper folder"]);
  });

  it("fails a test-named file inside test/fixtures", () => {
    expect(discoveryProblems(["test/fixtures/scratch.spec.ts"], include)).toEqual(["test/fixtures/scratch.spec.ts is named like a test inside a helper folder"]);
  });

  it("passes a matching test file and a plain helper file", () => {
    expect(discoveryProblems(["test/attack.test.ts", "test/support/fake-tenable.ts"], include)).toEqual([]);
  });

  it("runs every test file under test/ through the configured include", () => {
    expect(include.length).toBeGreaterThan(0);
    const files = listFiles(testRoot).map((file) => relative(repoRoot, file).split(sep).join("/"));
    const problems = discoveryProblems(files, include);
    expect(problems, problems.join("; ")).toEqual([]);
  });
});
