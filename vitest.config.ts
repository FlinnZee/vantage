import { defineConfig } from "vitest/config";

// Unit tests for the file parsers and the case model. They run under Node, and only files under
// src/ are picked up, so the site and build output never are.
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
    testTimeout: 20000,
  },
});
