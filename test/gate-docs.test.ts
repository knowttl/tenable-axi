import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const gateName = /(?<![\w/-])no-mistakes(?![\w-])/i;
const gateConfig = ".no-mistakes.yaml";

const findGateLines = (root: string): string[] => {
  const history = join(root, "docs", "design");
  const markdown = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return path === history ? [] : markdown(path);
    return /\.(md|markdown)$/i.test(entry.name) && !/^CHANGELOG\.[^.]+$/i.test(entry.name) ? [path] : [];
  });

  const guides = ["AGENTS.md", "CLAUDE.md", "CONTRIBUTING.md", "README.md"].map((name) => join(root, name));
  const hits = [...guides, ...markdown(join(root, "docs"))].flatMap((file) =>
    readFileSync(file, "utf8").split(/\r?\n/).flatMap((line, index) =>
      gateName.test(line) ? [`${relative(root, file)}:${index + 1}: ${line}`] : [],
    ),
  );
  if (existsSync(join(root, gateConfig))) hits.push(`${gateConfig}: file must not exist`);
  return hits;
};

test("active guides and repository configuration stay free of the retired gate", () => {
  expect(findGateLines(fileURLToPath(new URL("../", import.meta.url)))).toEqual([]);
});

const scanFixture = (files: Record<string, string>): string[] => {
  const root = mkdtempSync(join(tmpdir(), "tenable-axi-gate-"));
  try {
    mkdirSync(join(root, "docs"));
    const guides = { "AGENTS.md": "", "CLAUDE.md": "", "CONTRIBUTING.md": "", "README.md": "" };
    for (const [name, text] of Object.entries({ ...guides, ...files })) {
      const path = join(root, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
    return findGateLines(root).sort();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

test("the guard reports a restored root configuration even when empty", () => {
  expect(scanFixture({ ".no-mistakes.yaml": "" })).toEqual([".no-mistakes.yaml: file must not exist"]);
});

test("the guard reports each mention including links, historical wording and the dotted filename", () => {
  expect(scanFixture({
    "CONTRIBUTING.md": "See\n[No-Mistakes](guide.md)\nPreviously no-mistakes.",
    "docs/design.md": "Remove .no-mistakes.yaml",
  })).toEqual([
    "CONTRIBUTING.md:2: [No-Mistakes](guide.md)",
    "CONTRIBUTING.md:3: Previously no-mistakes.",
    `${join("docs", "design.md")}:1: Remove .no-mistakes.yaml`,
  ]);
});

test("the guard includes nested Markdown guides but excludes design history and changelogs", () => {
  expect(scanFixture({
    "docs/design/history.md": "no-mistakes",
    "docs/CHANGELOG.md": "no-mistakes",
    "docs/changelog-policy.MD": "no-mistakes",
    "docs/subdocs/design/guide.Markdown": "no-mistakes",
  })).toEqual([
    `${join("docs", "changelog-policy.MD")}:1: no-mistakes`,
    `${join("docs", "subdocs", "design", "guide.Markdown")}:1: no-mistakes`,
  ]);
});

test("the guard ignores longer hyphenated names and path segments", () => {
  expect(scanFixture({ "README.md": "no-mistakes-worktree and docs/no-mistakes" })).toEqual([]);
});
