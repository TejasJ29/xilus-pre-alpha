// Lint rules: JavaScript basics, TypeScript rules, security rules.
// eslint-config-prettier goes last so formatting is left to Prettier.
import { defineConfig } from "eslint/config";
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import security from "eslint-plugin-security";
import prettier from "eslint-config-prettier";

export default defineConfig(
  {
    ignores: [
      "node_modules/",
      ".npm-cache/",
      "sandbox/",
      "starter-project/",
      "tools/",
      ".tmp/",
      ".release/",
      "data/", // agents write here; their own eslint.config.js would run with our rights
      ".claude/worktrees/",
      "coverage/",
      "packages/web/dist/",
    ],
  },
  js.configs.recommended,
  tseslint.configs.recommended,
  security.configs.recommended,
  prettier,
);
