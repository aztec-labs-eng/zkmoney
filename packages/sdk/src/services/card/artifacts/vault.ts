// The Vault contract of the card system. The artifact is the compiled `contracts/target/vault-Vault.json` of the card
// repository. It loads only when a card flow needs it, so the wallet's first load does not carry it.
import artifact from "./vault-Vault.json" with { type: "json" }
export default artifact
