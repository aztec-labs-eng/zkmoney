import { migrated } from "@obsidion/lint-config"

export default migrated({
  tsconfigRootDir: import.meta.dirname,
  engine: ["src/engine/**/*.ts"],
  react: ["src/hooks/useStore.ts"],
  tests: ["test/engine/**/*.ts", "test/hooks/useStore.test.tsx"],
})
