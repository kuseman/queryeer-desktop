import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "main",
          include: ["src/main/**/*.test.ts"],
          exclude: [
            "src/main/backend/backend-integration.test.ts",
            "src/main/backend/packaged-backend.integration.test.ts"
          ],
          environment: "node"
        }
      },
      {
        test: {
          name: "core",
          include: ["src/core/**/*.test.ts", "eslint/**/*.test.js"],
          environment: "node"
        }
      },
      {
        test: {
          name: "renderer",
          include: ["src/renderer/**/*.test.ts", "src/renderer/**/*.test.tsx"],
          environment: "jsdom",
          setupFiles: ["src/vitest.setup.ts"]
        }
      },
      {
        test: {
          name: "integration",
          include: ["src/main/backend/backend-integration.test.ts"],
          environment: "node",
          pool: "forks",
          maxWorkers: 1,
          sequence: { groupOrder: 1 },
          isolate: false
        }
      },
      {
        test: {
          name: "plugins",
          include: ["src/plugins/**/*.test.ts", "src/plugins/**/*.test.tsx"],
          environment: "jsdom",
          setupFiles: ["src/vitest.setup.ts"]
        }
      }
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "html"]
    }
  }
});
