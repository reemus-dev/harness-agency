import {defineConfig} from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    pool: "forks",
    include: ["**/*.test.ts"],
    // The mod's tests run under `claude plugin test`, in the mod runtime.
    exclude: ["**/node_modules/**", "**/dist/**", "packages/claude/tests/**"],
  },
});
