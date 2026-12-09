import { migrated } from "@obsidion/lint-config"

export default migrated({
  tsconfigRootDir: import.meta.dirname,
  debt: true,
  react: ["src/**/*.ts", "src/**/*.tsx"],
  views: ["src/**/*.tsx"],
  pageTime: ["src/**/*.ts"],
  timerFree: ["src/**/*.ts"],
  tests: ["test/**/*.ts"],
  copyFreeTests: true,
})
