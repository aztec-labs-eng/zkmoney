#!/usr/bin/env node
// Measures a slice of the web wallet refactor against its frozen baseline.
// Baseline: the files the slice owns, at the commit the slice started from. Result: the net line change of every
// source and test file in the wallet packages since that commit, committed or not, so call-site edits count too.
// Usage: node scripts/slice-loc.mjs [--base <commit>] [--baseline <path>]...
// Without arguments it measures slice 1.
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { parseArgs } from "node:util"

const SLICE_1_BASELINE = [
  "packages/front-core/src/core/paymentsChat.ts",
  "packages/front-core/src/core/services/bridge/BridgeActivityFeed.ts",
  "packages/front-core/src/core/services/GlobalEventEmitter.ts",
  "packages/front-core/src/core/services/notifications/",
  "packages/front-core/src/core/services/pending-tx/",
  "packages/front-core/src/core/services/transactions/transactionFactories.ts",
  "packages/front-core/src/core/services/transactions/TransactionTracker.ts",
  "packages/front-core/src/core/services/transactions/TransferEventScanner.ts",
  "packages/front-core/src/core/services/transactions/TxLifecycleService.ts",
  "packages/front-core/src/core/services/transactions/WalletSyncCoordinator.ts",
  "packages/front-core/src/core/storages/BalanceStorage.ts",
  "packages/front-core/src/core/storages/RequestStorage.ts",
  "packages/front-core/src/core/storages/TransactionStorage.ts",
  "packages/front-core/src/hooks/useAsset.ts",
  "packages/front-core/src/hooks/useBalance.ts",
  "packages/front-core/src/hooks/useCachedRecords.ts",
  "packages/front-core/src/hooks/usePendingTx.ts",
  "packages/front-core/src/hooks/useStorage.ts",
  "packages/front-core/src/hooks/useSyncCatchingUp.ts",
  "packages/front-core/src/hooks/useTransactions.ts",
  "packages/front-core/src/utils/requestRows.ts",
  "packages/front-core/src/xmtp/requestFulfillmentReconciler.ts",
  "packages/web-wallet/src/features/contacts/ContactDetailScreen.tsx",
  "packages/web-wallet/src/features/contacts/useContactActivity.ts",
  "packages/web-wallet/src/features/notifications/NotificationsMount.tsx",
  "packages/web-wallet/src/features/operations/operationEntries.ts",
  "packages/web-wallet/src/features/operations/OperationsMount.tsx",
  "packages/web-wallet/src/features/requests/RequestsScreen.tsx",
  "packages/web-wallet/src/features/requests/useNonContactRequests.ts",
  "packages/web-wallet/src/platform/transactions/TransferScannerMount.tsx",
  "packages/web-wallet/src/ui/NotificationsPanel.tsx",
  "packages/web-wallet/src/ui/screens/ActivityScreen.tsx",
  "packages/web-wallet/src/ui/screens/activityView.ts",
  "packages/web-wallet/src/ui/screens/arrivingFunds.ts",
  "packages/web-wallet/src/ui/screens/HomeScreen.tsx",
  "packages/web-wallet/src/ui/screens/useActivityEntries.tsx",
]

const { values: args } = parseArgs({
  options: { base: { type: "string" }, baseline: { type: "string", multiple: true } },
})
const BASE = args.base ?? "e6d8ee810c"
const BASELINE = args.baseline ?? SLICE_1_BASELINE

const PACKAGES = [
  "packages/front-core",
  "packages/web-wallet",
  "packages/passkey-web",
  "packages/cli/xmtp-bot",
  "packages/lint-config",
]
const CODE = /\.(ts|tsx|mjs|js|json|css)$/
const IGNORED = /(^|\/)(package\.json|tsconfig[^/]*\.json|dist\/|node_modules\/)|\.md$/
const isTest = (path) => /\/(test|e2e)\/|\.test\.tsx?$|\.spec\.ts$/.test(path)

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 })
const lines = (text) => (text.length === 0 ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0))
const inScope = (path) => PACKAGES.some((p) => path.startsWith(`${p}/`)) && CODE.test(path) && !IGNORED.test(path)

const baselineFiles = git("ls-tree", "-r", "--name-only", BASE, "--", ...BASELINE).split("\n").filter(Boolean)
const baselineSrc = baselineFiles.reduce((sum, path) => sum + lines(git("show", `${BASE}:${path}`)), 0)

// Test files at the base that import a baseline module.
const modules = [...new Set(baselineFiles.map((path) => path.split("/").pop().replace(/\.tsx?$/, "")))]
const importPattern = `from ["'][^"']*/(${modules.join("|")})(\\.js)?["']`
let importing = ""
try {
  importing = git("grep", "-l", "-E", importPattern, BASE, "--", ...PACKAGES)
} catch {}
const baselineTestFiles = importing
  .split("\n")
  .filter(Boolean)
  .map((line) => line.slice(BASE.length + 1))
  .filter((path) => inScope(path) && isTest(path))
const baselineTests = baselineTestFiles.reduce((sum, path) => sum + lines(git("show", `${BASE}:${path}`)), 0)

const delta = { src: { added: 0, deleted: 0 }, test: { added: 0, deleted: 0 } }
for (const row of git("diff", "--numstat", "--no-renames", BASE, "--", ...PACKAGES).split("\n").filter(Boolean)) {
  const [added, deleted, path] = row.split("\t")
  if (!inScope(path) || added === "-") continue
  const bucket = delta[isTest(path) ? "test" : "src"]
  bucket.added += Number(added)
  bucket.deleted += Number(deleted)
}
for (const path of git("ls-files", "--others", "--exclude-standard", "--", ...PACKAGES).split("\n").filter(Boolean)) {
  if (!inScope(path)) continue
  delta[isTest(path) ? "test" : "src"].added += lines(readFileSync(path, "utf8"))
}

const report = (label, baseline, { added, deleted }, threshold) => {
  const net = added - deleted
  const cut = baseline === 0 ? 0 : (-net / baseline) * 100
  const verdict = cut >= threshold ? "pass" : "FAIL"
  console.log(
    `${label.padEnd(6)} baseline ${String(baseline).padStart(6)}  +${added} -${deleted} net ${net >= 0 ? "+" : ""}${net}` +
      `  cut ${cut.toFixed(1)}% (needs ${threshold}%) ${verdict}`,
  )
}

console.log(`base ${BASE}: ${baselineFiles.length} source files, ${baselineTestFiles.length} test files`)
report("source", baselineSrc, delta.src, 40)
report("tests", baselineTests, delta.test, 70)
