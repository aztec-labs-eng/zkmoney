import { readdirSync } from "node:fs"
import { migrated } from "@obsidion/lint-config"

const lint = migrated({
  tsconfigRootDir: import.meta.dirname,
  debt: true,
  // The guidelines' barrel ban covers components, so front-core builds its entries from barrels.
  allowBarrels: true,
  effectPrimitives: ["src/react/useAfter.ts", "src/react/useLookup.ts"],
  pageTime: [
    "src/engine/**/*.ts",
    "src/core/**/*.ts",
    "src/oxide/**/*.ts",
    "src/storageMigrations/**/*.ts",
    "src/xmtp/**/*.ts",
    "src/utils/**/*.ts",
  ],
  // Two polls in core/ keep their own waits until their owners replace them: the migration run's,
  // with ZKM-1625's Task, and the rotation driver's, which ZKM-1944 (#4835) moves into the engine.
  timerFree: [
    "src/engine/**/*.ts",
    "src/core/*.ts",
    "src/core/!(migration|rotation)/**/*.ts",
    "src/core/migration/!(runMetadataMigration).ts",
    "src/core/rotation/!(rotationDriver).ts",
    "src/oxide/**/*.ts",
    "src/storageMigrations/**/*.ts",
    "src/xmtp/**/*.ts",
    "src/utils/**/*.ts",
  ],
  // The Runtime and its Queries, Services, Milestones and `debounced`, and the Page clock, own the
  // engine's timers.
  timerOwners: [
    "src/engine/runtime/runtime.ts",
    "src/engine/runtime/query.ts",
    "src/engine/runtime/service.ts",
    "src/engine/runtime/milestones.ts",
    "src/engine/runtime/lookup.ts",
    "src/engine/store/clock.ts",
  ],
  copyFreeTests: true,
  engine: [
    "src/engine/**/*.ts",
    "src/storageMigrations/**/*.ts",
    "src/core/paymentRequest/requestLinkMint.ts",
    "src/types/networkStamp.ts",
    "src/core/services/holdings/*.ts",
    "src/core/services/moves/**/*.ts",
    "src/core/sponsorship/allowanceStore.ts",
    "src/core/services/transactions/TransferEventScanner.ts",
    "src/core/services/transactions/WalletSyncCoordinator.ts",
    "src/core/services/paylink/paylinkRescan.ts",
    "src/core/services/paylink/PaylinkClaimReconciler.ts",
    "src/core/services/bridge/withdrawalPhases.ts",
    "src/core/services/crossChain/acrossFill.ts",
    "src/oxide/sipaClaim.ts",
    "src/oxide/sipaScan.ts",
    "src/oxide/sipaRows.ts",
    "src/oxide/registrationRefunds.ts",
    "src/oxide/oxideRegistration.ts",
    "src/oxide/oxideRegistrationDeps.ts",
    "src/oxide/chainFacts.ts",
    "src/oxide/chainReads.ts",
  ],
  react: ["src/**/*.ts", "src/**/*.tsx"],
  views: ["src/**/*.tsx"],
  // store.ts says beside `depth` and `queue` why the Store primitive keeps its batch at module level.
  moduleStateIgnores: ["src/engine/store/store.ts"],
  tests: [
    "test/engine/**/*.ts",
    "test/core/failureReason.test.ts",
    "test/types/networkStamp.test.ts",
    "test/paymentRequest/requestLinkMint.test.ts",
    "test/services/transactions/transferScanCommit.test.ts",
    "test/services/transactions/TransferEventScanner.test.ts",
    "test/services/transactions/WalletSyncCoordinator.test.ts",
    "test/services/transactions/balanceReadBeforeClaim.test.ts",
    "test/services/paylinkRescan.test.ts",
    "test/services/holdings/*.ts",
    "test/services/moves/**/*.ts",
    "test/sponsorship/allowanceStore.test.ts",
    "test/utils/transferFixture.ts",
    "test/services/pendingPaylinkMigration.test.ts",
    "test/services/crossChain/acrossFill.test.ts",
    "test/oxide/pipeline/*.ts",
    "test/oxide/registrationRecovery.test.ts",
    "test/oxide/oxideRegistrationFakes.ts",
    "test/oxide/oxideRegistrationResume.test.ts",
    "test/oxide/chainFacts.test.ts",
    "test/oxide/chainFactsDeps.ts",
    "test/oxide/chainReads.test.ts",
    "test/oxide/savingsPrices.test.ts",
    "test/e2e/reorg.e2e.ts",
    "test/services/deposits/sipa/sipaAddress.l1.test.ts",
  ],
})

// React stays in src/react/, images in src/assets/ and OPFS code in src/opfs/, so `./headless`
// reaches none of them (scripts/check-headless.mjs checks the whole graph). src/react/ imports files,
// not barrels.
const folder = (name) => `^\\.\\.?/(?:\\.\\./)*${name}(?:/.*)?$`
const REACT = [
  {
    regex: "^(react|react-dom|react-router-dom)(/.*)?$",
    message: "React code lives in src/react/.",
  },
  { regex: folder("react"), message: "Only src/react/ imports src/react/." },
]
const SELF = {
  regex: "^@obsidion/front-core(/.*)?$",
  message: "Import front-core's own files by path.",
}
const IMAGES = [
  { regex: "\\.(png|svg|jpe?g|gif|webp)$", message: "Images live in src/assets/." },
  { regex: folder("assets"), message: "Only src/assets/ imports src/assets/." },
]
const OPFS = [
  { regex: "^@aztec-labs/kv-store/sqlite-opfs$", message: "OPFS code lives in src/opfs/." },
  { regex: folder("opfs"), message: "Only src/opfs/ imports src/opfs/." },
]
const barrels = readdirSync(new URL("src", import.meta.url), { recursive: true })
  .filter((file) => /(^|\/)index\.ts$/.test(file))
  .map((file) => file.replace(/\/?index\.ts$/, ""))
const BARRELS = [
  {
    regex: `^\\.\\.?(?:/(?:${["headless", ...barrels].filter(Boolean).join("|")}))?(?:/index)?$`,
    message: "src/react/ imports the file that defines a name, not a barrel.",
  },
]
const restrict = (patterns) => ({
  "@typescript-eslint/no-restricted-imports": ["error", { patterns: [SELF, ...patterns] }],
})

export default [
  ...lint,
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/react/**", "src/assets/**", "src/opfs/**"],
    rules: restrict([...REACT, ...IMAGES, ...OPFS]),
  },
  { files: ["src/react/**/*.{ts,tsx}"], rules: restrict([...IMAGES, ...OPFS, ...BARRELS]) },
  { files: ["src/assets/**/*.{ts,tsx}"], rules: restrict([...REACT, ...OPFS]) },
  { files: ["src/opfs/**/*.ts"], rules: restrict([...REACT, ...IMAGES]) },
]
