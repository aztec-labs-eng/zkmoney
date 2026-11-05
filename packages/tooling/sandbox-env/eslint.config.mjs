import { migrated } from "@obsidion/lint-config"

export default migrated({
  tsconfigRootDir: import.meta.dirname,
  engine: ["scripts/holdings/*.ts", "scripts/lib/*.ts"],
  tests: ["test/**/*.ts"],
})
