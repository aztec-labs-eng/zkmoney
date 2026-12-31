import { migrated } from "@obsidion/lint-config"

export default migrated({
  tsconfigRootDir: import.meta.dirname,
  debt: true,
  engine: ["src/**/*.ts"],
  tests: ["test/**/*.ts"],
  platformStorage: ["src/platform/prefs.ts", "src/platform/usage.ts"],
  copyFreeTests: true,
})
