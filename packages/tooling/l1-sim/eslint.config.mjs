import { migrated } from "@obsidion/lint-config"

// Test infrastructure: the base rules, no swallowed errors and no module mocks.
export default migrated({ tsconfigRootDir: import.meta.dirname, tests: ["src/**/*.ts", "test/**/*.ts"] })
