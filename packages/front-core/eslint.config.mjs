import { migrated } from "@obsidion/lint-config"

export default migrated({
  tsconfigRootDir: import.meta.dirname,
  engine: ["src/engine/**/*.ts"],
  react: ["src/hooks/useStore.ts", "src/hooks/useAsset.ts", "src/contexts/useSavingsContext.tsx"],
  tests: [
    "test/engine/**/*.ts",
    "test/hooks/useStore.test.tsx",
    "test/core/failureReason.test.ts",
    "test/services/transactions/transferScanCommit.test.ts",
    "test/hooks/useSavings.test.tsx",
    "test/utils/activityFixture.ts",
  ],
})
