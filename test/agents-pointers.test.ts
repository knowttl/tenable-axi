import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const agents = read("AGENTS.md");
const agentsHeadings = agents
  .split("\n")
  .filter((line) => line.startsWith("#"))
  .map((line) => line.replace(/^#+\s*/, "").toLowerCase().replace(/[^a-z0-9 -]/g, "").replace(/ /g, "-"));

describe("AGENTS.md pointers", () => {
  it("stays under 25 lines", () => {
    expect(agents.replace(/\n$/, "").split("\n").length).toBeLessThan(25);
  });

  it("stays under 4096 bytes", () => {
    expect(Buffer.byteLength(agents, "utf8")).toBeLessThan(4096);
  });

  it("does not paste the bstack Non-negotiables", () => {
    expect(agents).not.toMatch(/non-negotiables/i);
  });

  it("does not paste the canonical test-quality block", () => {
    expect(agents).not.toMatch(/canonical source:/i);
    expect(agents).not.toMatch(/\*\*test quality\.?\*\*/i);
    expect(agents).not.toMatch(/trust upstream invariants/i);
  });

  it("does not say tests are never required first", () => {
    expect(agents).not.toMatch(/tests are never required first/i);
  });

  it("is linked only through anchors that exist", () => {
    for (const path of ["CONTRIBUTING.md", "docs/design.md", "README.md"]) {
      for (const match of read(path).matchAll(/AGENTS\.md#([a-z0-9-]+)/g)) {
        expect(agentsHeadings, `${path} links to missing AGENTS.md#${match[1]}`).toContain(match[1]);
      }
    }
  });

  it("keeps review instructions free of removed AGENTS.md test rules", () => {
    const config = read(".no-mistakes.yaml");
    expect(config).not.toMatch(/"Test quality" rules in AGENTS\.md/);
    expect(config).not.toMatch(/rule number/);
    expect(config).not.toMatch(/Never ask for a test to be written first/);
  });

  it("requires each test in the design recipe to name one behaviour", () => {
    const recipe = read("docs/design.md").split("## Change recipe and tests")[1]?.split("\n## ")[0] ?? "";
    expect(recipe).toMatch(/names one behaviou?r/);
  });
});
