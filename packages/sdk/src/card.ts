// `@obsidion/sdk/card`: the card Vaults of an account. Only the card screens import it, so the wallet's
// first load does not carry it, and the Vault artifact it fetches stays in a chunk of its own.

export {
  RAIN_PROVIDER_TAG,
  asciiField,
  cardCommitment,
  cardRequestId,
  hashText,
  publicKeyOf,
  recoveryKey,
  sessionKey,
  sessionMessage,
  signSessionChallenge,
  vaultSecrets,
  type SchnorrSignature,
} from "./card/cardKeys.js"
export { cosignatureLimbs, type CosignatureBody } from "./card/cosignature.js"
export {
  CardVaultService,
  type CardAccount,
  type CardToken,
  type CardSystemConfig,
  type VaultHandle,
  type VaultInit,
  type VaultSend,
} from "./card/CardVaultService.js"
export { MAX_TOKEN_CALLS, splitAmount } from "./card/splitAmount.js"
export { loadVaultArtifact, vaultInstance, vaultOfAccount } from "./card/vaultInstance.js"
export { NEVER, type VaultView } from "./card/vaultView.js"
export {
  openKeyBox,
  sealKeyBox,
  sealVaultKeys,
  vaultKeyPlaintext,
  type VaultKeyPlaintext,
} from "./card/vaultKeysSeal.js"
