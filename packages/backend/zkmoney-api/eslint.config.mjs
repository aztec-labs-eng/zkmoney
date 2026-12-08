import { migrated } from "@zkmoney/lint-config"

export default migrated({
  tsconfigRootDir: import.meta.dirname,
  tests: ["test/**/*.ts"],
})
