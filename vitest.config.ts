import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["tests/**/*.test.ts"],
    exclude: ["tests/integration.test.ts"], // integration runs separately (needs live server)
    testTimeout: 30000,
    setupFiles: ["tests/setup.ts"],
  },
});
