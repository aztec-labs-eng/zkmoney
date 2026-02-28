// @ts-check

import path from "path"
import { fileURLToPath } from "url"
import eslint from "@eslint/js"
import tseslint from "typescript-eslint"

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export default tseslint.config(eslint.configs.recommended, tseslint.configs.recommended, {
  languageOptions: {
    parserOptions: {
      tsconfigRootDir: __dirname,
    },
  },
  rules: {
    "@typescript-eslint/no-explicit-any": "warn",
    "@typescript-eslint/no-non-null-assertion": "warn",
    "@typescript-eslint/no-unused-vars": "warn",
    "@typescript-eslint/no-empty-function": "off",
    "no-console": "off",
    "prefer-const": "warn",
    "no-empty": "off",
    "no-useless-catch": "off",
    "no-case-declarations": "off",
  },
  ignores: ["node_modules", "dist", "build", "*.log", ".env"],
})
