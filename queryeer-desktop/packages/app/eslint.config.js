import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";
import packageBoundary from "./eslint/package-boundary.js";
import packageBoundaries from "./eslint/package-boundaries.json" with { type: "json" };

export default tseslint.config(
  {
    ignores: ["out/**", "release/**", "node_modules/**", "coverage/**"]
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }]
    }
  },
  // Plugin folders that become their own packages may only import public API and the listed gaps (F28)
  ...Object.entries(packageBoundaries).map(([folder, { with: withFolders = [], allowed, allowedInTests }]) => ({
    files: [folder, ...withFolders].map((entry) => `src/${entry}/**/*.{ts,tsx}`),
    plugins: { queryeer: packageBoundary },
    rules: { "queryeer/package-boundary": ["error", { folder, with: withFolders, allowed, allowedInTests }] }
  })),
  {
    files: ["src/main/**/*.ts", "src/preload/**/*.ts"],
    languageOptions: {
      globals: {
        ...globals.node
      }
    }
  },
  {
    files: ["src/renderer/**/*.{ts,tsx}"],
    languageOptions: {
      globals: {
        ...globals.browser
      }
    }
  },
  {
    files: ["src/**/*.test.{ts,tsx}"],
    languageOptions: {
      globals: {
        ...globals.node
      }
    }
  },
  {
    files: ["scripts/**/*.mjs"],
    languageOptions: {
      globals: {
        ...globals.node
      }
    }
  },
  {
    files: ["scripts/**/*.cjs"],
    languageOptions: {
      globals: {
        ...globals.node
      }
    },
    rules: {
      "@typescript-eslint/no-require-imports": "off"
    }
  }
);
