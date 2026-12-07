import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import config from "../vitest.config.js";

const testRoot = fileURLToPath(new URL("../test/", import.meta.url));
const helperDirectories = new Set(["support", "fixtures"]);

const listFiles = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return helperDirectories.has(entry.name) ? [] : listFiles(join(directory, entry.name));
    return [join(directory, entry.name)];
  });

describe("test discovery", () => {
  it("runs every file under test/ outside helper folders through the configured include", () => {
    const include = config.test?.include ?? [];
    expect(include.length).toBeGreaterThan(0);
    const patterns = include.map((glob) => {
      const suffix = glob.replace(/^\*\*\/|^test\/\*\*\//, "");
      return new RegExp(`^${suffix.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")}$`);
    });
    const undiscovered = listFiles(testRoot)
      .map((file) => relative(testRoot, file))
      .filter((file) => !patterns.some((pattern) => pattern.test(file.split("/").pop() ?? file)));
    expect(undiscovered, `files under test/ the required test command never runs: ${undiscovered.join(", ")}`).toEqual([]);
  });
});
