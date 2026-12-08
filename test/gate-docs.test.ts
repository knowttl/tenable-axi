import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { findGateLines } from "./support/gate-docs.js";

const withRepo = (files: Record<string, string>, run: (root: string) => void): void => {
  const root = mkdtempSync(join(tmpdir(), "tenable-axi-gate-"));
  try {
    mkdirSync(join(root, "docs"));
    const all = { "AGENTS.md": "clean\n", "CLAUDE.md": "clean\n", "CONTRIBUTING.md": "clean\n", "README.md": "clean\n", ...files };
    for (const [name, text] of Object.entries(all)) {
      mkdirSync(join(root, name, ".."), { recursive: true });
      writeFileSync(join(root, name), text);
    }
    run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

test("repo instruction files and docs never name the retired gate", () => {
  expect(findGateLines(".")).toEqual([]);
});

test("guard lists file:line for a gate name inside a markdown link", () => {
  withRepo({ "CONTRIBUTING.md": "ok\nSee [No-Mistakes](https://example.com/a.b) for the merge gate.\n" }, (root) => {
    const found = findGateLines(root);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("CONTRIBUTING.md:2");
  });
});

test("guard flags a historical sentence that still uses the gate name as a word", () => {
  withRepo({ "docs/notes.md": "Before 2026 the gate was no-mistakes.\n" }, (root) => {
    expect(findGateLines(root)).toHaveLength(1);
  });
});

test("guard passes refusal wording for the dot directory and hyphenated names", () => {
  withRepo(
    {
      "AGENTS.md": "The gate refuses .no-mistakes and worktree folders as targets.\nThe gate ignores no-mistakes-worktree folders.\n",
      "README.md": "Path docs/no-mistakes is not a word hit.\n",
    },
    (root) => {
      expect(findGateLines(root)).toEqual([]);
    },
  );
});

test("guard skips docs/design and changelog files", () => {
  withRepo(
    {
      "docs/design/history.md": "no-mistakes was the gate.\n",
      "docs/CHANGELOG.md": "no-mistakes was the gate.\n",
      "CONTRIBUTING.md": "clean\n",
    },
    (root) => {
      expect(findGateLines(root)).toEqual([]);
    },
  );
});

test("guard flags the gate config filename named in docs", () => {
  withRepo({ "docs/design.md": "T1 configures `.no-mistakes.yaml` for the gate.\n" }, (root) => {
    const found = findGateLines(root);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("docs/design.md:1");
  });
});

test("guard fails when the gate config file exists at the repo root", () => {
  withRepo({ ".no-mistakes.yaml": "x: 1\n" }, (root) => {
    const found = findGateLines(root);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(".no-mistakes.yaml");
  });
});

test("guard scans every markdown extension and guides whose names contain changelog", () => {
  withRepo(
    {
      "docs/guide.MD": "no-mistakes gate\n",
      "docs/notes.markdown": "no-mistakes gate\n",
      "docs/changelog-policy.md": "no-mistakes gate\n",
      "docs/CHANGELOG.md": "no-mistakes gate\n",
    },
    (root) => {
      const found = findGateLines(root).join("\n");
      expect(found).toContain("guide.MD:1");
      expect(found).toContain("notes.markdown:1");
      expect(found).toContain("changelog-policy.md:1");
      expect(found).not.toContain("CHANGELOG.md");
    },
  );
});
