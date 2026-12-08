import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const gatePhrases = [
  "`.no-mistakes.yaml` separates",
  "`.no-mistakes.yaml` declares",
  "per `.no-mistakes.yaml`",
  "no-mistakes gate",
  "no-mistakes pipeline",
  "validated by no-mistakes",
  "validated through no-mistakes",
];

const listMarkdown = (path: string): string[] => {
  if (statSync(path).isFile()) return [path];
  return readdirSync(path).flatMap((entry) => listMarkdown(join(path, entry)));
};

test("instruction files and docs do not describe no-mistakes as the current gate", () => {
  const files = ["AGENTS.md", "CLAUDE.md", "CONTRIBUTING.md", "README.md", ...listMarkdown("docs")].filter(
    (name) => !/CHANGELOG/i.test(name),
  );
  const offenders = files.flatMap((file) =>
    readFileSync(file, "utf8")
      .split("\n")
      .flatMap((line, index) => (gatePhrases.some((phrase) => line.toLowerCase().includes(phrase)) ? [`${file}:${index + 1}: ${line}`] : [])),
  );
  expect(offenders).toEqual([]);
});
