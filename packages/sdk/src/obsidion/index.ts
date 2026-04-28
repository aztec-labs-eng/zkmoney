// Alpha account (default exports)
export { ObsidionAccount } from "./alpha/account/ObsidionAccount.js"
export { ObsidionAccountContractManager } from "./alpha/account/ObsidionAccountContractManager.js"
export { ObsidionAccountEntrypoint } from "./alpha/account/ObsidionAccountEntrypoint.js"
export {
  buildRecoveryTxRequest,
  buildRecoveryTxRequestFromSecrets,
} from "./alpha/account/recovery.js"
export * from "./alpha/auth/index.js"
export * from "./ObsidionWallet.js"
export * from "./ObsidionAlphaTestWallet.js"
// Public proving-progress helper (PerfBucketAccumulator stays internal).
export { proveTxWithProgress } from "./proving-progress-helpers.js"
// ObsidionWalletTest is NOT barrel-exported: it imports @aztec/pxe/server (Node.js-only)
// which pulls lmdb/native binaries into the mobile bundle. Import it directly where needed:
//   import { ObsidionWalletTest } from "@obsidion/sdk/obsidion/ObsidionWalletTest.js"

// ObsidionWalletBackend is NOT barrel-exported for the same reason (imports @aztec/pxe/server).
// Backend services should import directly:
//   import { ObsidionWalletBackend } from "@obsidion/sdk/obsidion/ObsidionWalletBackend.js"
