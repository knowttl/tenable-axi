import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const agentsHeadings = read("AGENTS.md")
  .split("\n")
  .filter((line) => line.startsWith("#"))
  .map((line) => line.replace(/^#+\s*/, "").toLowerCase().replace(/[^a-z0-9 -]/g, "").replace(/ /g, "-"));

test("markdown links into AGENTS.md anchors resolve", () => {
  for (const path of ["CONTRIBUTING.md", "docs/design.md", "README.md"]) {
    for (const match of read(path).matchAll(/AGENTS\.md#([a-z0-9-]+)/g)) {
      assert.ok(agentsHeadings.includes(match[1]), `${path} links to missing AGENTS.md#${match[1]}`);
    }
  }
});

test("review instructions do not cite removed AGENTS.md test rules or forbid failing-first tests", () => {
  const config = read(".no-mistakes.yaml");
  assert.doesNotMatch(config, /"Test quality" rules in AGENTS\.md/);
  assert.doesNotMatch(config, /rule number/);
  assert.doesNotMatch(config, /Never ask for a test to be written first/);
});

test("design change recipe requires each test to name one behaviour", () => {
  const recipe = read("docs/design.md").split("## Change recipe and tests")[1].split("\n## ")[0];
  assert.match(recipe, /names one behaviou?r/);
});
