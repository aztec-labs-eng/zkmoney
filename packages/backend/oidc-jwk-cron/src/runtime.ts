// The exact heavy runtime graph used after profile/secrets boot. Keeping it behind one local
// module lets the production deploy-tree smoke test resolve every dependency without contacting
// an Aztec node, an OIDC provider, or AWS.
export {
  ContractService,
  getDeployAdminAccount,
  NodeContractServiceStorage,
  ObsidionWalletBackend,
  OidcKeyRegistryServer,
  PasswordFPCPaymentMethod,
  createNode,
} from "@obsidion/sdk/backend"
export { Fr } from "@aztec-labs/aztec.js/fields"
export { Gas, GasSettings } from "@aztec-labs/stdlib/gas"
export { BlockNumber } from "@aztec-labs/foundation/branded-types"
export { resolvePasswordFpc } from "./fpc/resolvePasswordFpc.js"
export { JWKSyncService } from "./services/JWKSyncService.js"
export { SyncStateStore } from "./services/SyncStateStore.js"
