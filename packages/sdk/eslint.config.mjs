import { migrated } from "@obsidion/lint-config"

export default migrated({
  tsconfigRootDir: import.meta.dirname,
  engine: ["src/oxide/holdings/**/*.ts", "src/sandbox/tokenImmutables.ts"],
  tests: ["test/**/*.ts"],
})
