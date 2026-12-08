import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const gateName = /(?<![.\w/-])no-mistakes(?![\w-])/i;
const gateConfig = ".no-mistakes.yaml";

const listMarkdown = (dir: string): string[] => {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return path === join(dir, "design") && dir.endsWith("docs") ? [] : listMarkdown(path);
    return /\.(md|markdown)$/i.test(entry.name) && !/^CHANGELOG(\.[^.]+)?$/i.test(entry.name) ? [path] : [];
  });
};

export const findGateLines = (root: string): string[] => {
  const rootFiles = ["AGENTS.md", "CLAUDE.md", "CONTRIBUTING.md", "README.md"].map((name) => join(root, name)).filter(existsSync);
  const hits = [...rootFiles, ...listMarkdown(join(root, "docs"))].flatMap((file) =>
    readFileSync(file, "utf8")
      .split("\n")
      .flatMap((line, index) => (gateName.test(line) ? [`${relative(root, file)}:${index + 1}: ${line}`] : [])),
  );
  return existsSync(join(root, gateConfig)) ? [...hits, `${gateConfig}: file must not exist`] : hits;
};
