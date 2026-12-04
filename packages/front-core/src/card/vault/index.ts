// The card vault, behind its own entry: the card package carries the vault artifact, so the root entry does not load it.
export {
  type CardVaultDeps,
  type CardVaultService,
  type PreparedVaultRegistration,
  type VaultRegistrationBody,
  type VaultSendAttempt,
  createCardVaultService,
} from "./cardVaultService"
