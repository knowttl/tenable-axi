import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { findGateLines } from "./support/gate-docs.js";

test("instruction files and docs do not describe no-mistakes as the current gate", () => {
  expect(findGateLines(".")).toEqual([]);
});

test("guard flags a direct statement that no-mistakes is the current merge gate", () => {
  const root = mkdtempSync(join(tmpdir(), "tenable-axi-gate-"));
  try {
    mkdirSync(join(root, "docs"));
    for (const name of ["AGENTS.md", "CLAUDE.md", "README.md"]) writeFileSync(join(root, name), "clean\n");
    writeFileSync(join(root, "CONTRIBUTING.md"), "Pull requests pass through the merge gate, which is no-mistakes today.\nno-mistakes is the required merge gate.\n");
    writeFileSync(join(root, "docs/CHANGELOG.md"), "no-mistakes is the required merge gate.\n");
    const found = findGateLines(root);
    expect(found).toHaveLength(2);
    expect(found.every((line) => line.includes("CONTRIBUTING.md"))).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
