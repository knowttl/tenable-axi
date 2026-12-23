import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { catalogue, mutationOperations } from "../src/catalogue.js";
import { commandEffect, commandEffectsDocument } from "../src/command-effects.js";

test("publishes the current command-effects.json", () => {
  expect(readFileSync(new URL("../command-effects.json", import.meta.url), "utf8")).toBe(commandEffectsDocument());
});

test.each(Object.entries(catalogue).flatMap(([name, entry]) => {
  const operation = (entry as { operationId?: string }).operationId;
  return operation && Object.hasOwn(mutationOperations, operation) && !mutationOperations[operation]!.vendorRead ? [name] : [];
}))("labels %s a write because it needs the write setting", (command) => {
  expect(commandEffect(command)).toBe("write");
});

test.each([
  ["export asset start", "read"], ["export finding start", "read"], ["export attack-path start", "read"],
  ["export attack-technique start", "read"], ["export mitre-heatmap start", "read"],
  ["raw write", "write"], ["tag value bulk-delete", "write"], ["raw get", "read"], ["setup hooks", "local"],
])("labels %s as %s", (command, effect) => {
  expect(commandEffect(command)).toBe(effect);
});
