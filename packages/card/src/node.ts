// The node entry of the card client: no React, no DOM. The e2e run imports it as `@obsidion/card/node`.
// Build the wallet and a `CardChain` of it, then:
//
//   const card = new CardClient({ chain, baseUrl, accountSecret, passkey })
//   await card.bind()
//   await card.apply({ kycProof: "dev-test-proof", phone, email, disclosuresAccepted: true })
//   const vault = await card.createAndFundVault(0, units)
//   const { cardId } = await card.issue(vault, vault.txHash)
//   await card.addCard(vault, cardId)
//   await card.register(vault, false)
//   await card.withdraw(vault, units)
//   await card.requestExit(vault, units) // later: card.finishExit(vault, units)
export { CardClient, type CardClientOptions, type FoundVault } from "./client.js"
export { CardApi, CardApiError, SandboxApi } from "./api.js"
export { SoftwarePasskey } from "./passkey.js"
export { vaultKeysOf, vaultInstance, type ProgramConfig, type VaultKeys } from "./derive.js"
export {
  VaultService,
  chunks,
  type CardChain,
  type UserVault,
  type VaultView,
  type Cosignature,
  type Binding,
} from "./vault.js"
export { deriveCardAuthKey, bindChallenge, requestDigest, type PasskeySigner } from "./auth.js"
export { loadCardArtifacts } from "./artifacts.js"
