import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { minimatch } from "minimatch"

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..")

const EXTENSIONS = ["ts", "tsx", "mts", "cts", "js", "mjs", "cjs"]
const SUFFIXES = ["test", "spec", "e2e"]
const DIRECTORIES = ["test", "tests", "e2e", "__tests__"]

// Test files, plus the helpers, fixtures and setup files that live beside them.
export const TEST_FILES = EXTENSIONS.flatMap((ext) => [
  ...SUFFIXES.map((suffix) => `**/*.${suffix}.${ext}`),
  ...DIRECTORIES.map((dir) => `**/${dir}/**/*.${ext}`),
])
export const IGNORES = ["**/dist/**", "**/node_modules/**", "vendor/**", "**/*.d.ts"]

// ESLint matches config globs this way.
const matches = (path, globs) => globs.some((glob) => minimatch(path, glob, { dot: true }))
export const isTestFile = (path) => matches(path, TEST_FILES) && !matches(path, IGNORES)
