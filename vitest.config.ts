import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["test/support/deny-network.ts"],
    allowOnly: false,
    reporters: ["default", {
      onTestRunEnd(modules) {
        for (const module of modules) {
          for (const test of module.children.allTests("skipped")) {
            console.error(`${module.relativeModuleId}: ${test.fullName} did not run. Remove the skip or implement the todo.`);
            process.exitCode = 1;
          }
        }
      },
    }],
  },
});
