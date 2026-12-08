import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const gatePhrases = [
  "`.no-mistakes.yaml` separates",
  "`.no-mistakes.yaml` declares",
  "per `.no-mistakes.yaml`",
  "no-mistakes gate",
  "no-mistakes pipeline",
  "validated by no-mistakes",
  "validated through no-mistakes",
];

const gatePatterns = [/no-mistakes\b[^.]*\b(gate|pipeline)\b/i, /\b(gate|pipeline)\b[^.]*\bno-mistakes/i];

const listMarkdown = (path: string): string[] => {
  if (statSync(path).isFile()) return [path];
  return readdirSync(path).flatMap((entry) => listMarkdown(join(path, entry)));
};

export const findGateLines = (root: string): string[] => {
  const files = ["AGENTS.md", "CLAUDE.md", "CONTRIBUTING.md", "README.md", ...listMarkdown(join(root, "docs"))]
    .map((name) => (name.startsWith(root) ? name : join(root, name)))
    .filter((name) => !/CHANGELOG/i.test(name));
  return files.flatMap((file) =>
    readFileSync(file, "utf8")
      .split("\n")
      .flatMap((line, index) => (gatePhrases.some((phrase) => line.toLowerCase().includes(phrase)) || gatePatterns.some((pattern) => pattern.test(line)) ? [`${file}:${index + 1}: ${line}`] : [])),
  );
};
