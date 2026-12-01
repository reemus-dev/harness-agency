import {defineConfig} from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    pool: "forks",
    include: ["**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**"],
    // [UNTIL] Agency's tests land: vitest fails when it finds no test files.
    passWithNoTests: true,
  },
});
