import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "coverage/**",
      "examples/office-demo/build/**",
      "dist/**",
      ".build-tools/**",
      "eslint.config.js",
      "node_modules/**",
      "field-skills/tests/**",
      "test/fixtures/bin/**"
    ]
  },
  eslint.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname
      }
    },
    rules: {
      "@typescript-eslint/explicit-function-return-type": "error"
    }
  },
  {
    files: ["scripts/**/*.mjs", "assets/skills/**/scripts/**/*.mjs", "field-skills/**/scripts/**/*.mjs"],
    ...tseslint.configs.disableTypeChecked
  },
  {
    files: ["scripts/**/*.mjs", "assets/skills/**/scripts/**/*.mjs", "field-skills/**/scripts/**/*.mjs"],
    rules: {
      "@typescript-eslint/explicit-function-return-type": "off"
    }
  },
  {
    files: ["field-skills/**/scripts/**/*.mjs"],
    languageOptions: {
      globals: Object.fromEntries([
        "process", "console", "Buffer", "setTimeout", "clearTimeout", "setInterval",
        "clearInterval", "AbortController", "AbortSignal", "URL", "fetch", "performance",
        "TextDecoder", "TextEncoder", "structuredClone"
      ].map(name => [name, "readonly"]))
    },
    rules: {
      "no-undef": "error",
      "@typescript-eslint/no-unused-vars": ["error", { ignoreRestSiblings: true }]
    }
  }
);
