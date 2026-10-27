import { migrated } from "@obsidion/lint-config"

export default migrated({
  tsconfigRootDir: import.meta.dirname,
  react: [
    "src/dev/DemoEmptyBalance.tsx",
    "src/features/contacts/ContactPayScreen.tsx",
    "src/features/migration/MigrationDetectionMount.tsx",
    "src/features/paylink/NewLinkScreen.tsx",
    "src/features/savings/MoveFundsSheet.tsx",
    "src/features/savings/SavingsProvider.tsx",
    "src/features/withdraw/WithdrawFreshModal.tsx",
    "src/features/withdraw/WithdrawToWalletModal.tsx",
    "src/platform/storage/activity.ts",
    "src/platform/useWalletRuntime.ts",
    "src/ui/screens/HomeScreen.tsx",
  ],
  tests: ["test/activityStore.test.ts", "test/fixedCents.test.ts", "test/support/balances.ts"],
})
