import { migrated } from "@obsidion/lint-config"

// The in-process E2E world: the base rules, no swallowed errors and no module mocks.
export default migrated({ tsconfigRootDir: import.meta.dirname, tests: ["scripts/e2e-world/**/*.{ts,mjs}"] })
