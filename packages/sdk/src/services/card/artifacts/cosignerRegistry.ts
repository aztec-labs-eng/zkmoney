// The Co-signer Registry contract. The user's PXE needs it, because `Vault.withdraw` reads the co-signer's key there.
import artifact from "./cosigner_registry-CosignerRegistry.json" with { type: "json" }
export default artifact
