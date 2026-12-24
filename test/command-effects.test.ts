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

test("labels a command it does not know a write", () => {
  expect(commandEffect("synthetic unknown")).toBe("write");
});

test.each([
  ["export asset start", "read"], ["export finding start", "read"], ["export attack-path start", "read"],
  ["export attack-technique start", "read"], ["export mitre-heatmap start", "read"],
  ["raw write", "write"], ["tag value bulk-delete", "write"], ["raw get", "read"], ["setup hooks", "local"],
])("labels %s as %s", (command, effect) => {
  expect(commandEffect(command)).toBe(effect);
});

test("the inventory labels every planned command with the same read or write effect", () => {
  const inventory = JSON.parse(readFileSync(new URL("../inventory/capabilities.json", import.meta.url), "utf8")) as
    { operations: { disposition: string; plannedCommands: string[] }[] };
  const wrong = inventory.operations.flatMap((operation) => operation.plannedCommands.filter((command) =>
    Object.hasOwn(catalogue, command) && (operation.disposition === "v1-write") !== (commandEffect(command) === "write")));
  expect(wrong).toEqual([]);
  expect(inventory.operations.some((operation) => operation.plannedCommands.includes("tag category create") && operation.disposition === "v1-write")).toBe(true);
});
