// place artifacts used in the wallet-web here
export * from "./KernelAccount.js"
export * from "./EcdsaK256Module.js"
export * from "./WebauthnModule.js"
export * from "./ObsidionDeployerFPC.js"
export * from "./EmailRegistry.js"
export * from "./IdentityRegistry.js"
export * from "./DevModule.js"
export * from "./AccountEscrow.js"
export * from "./Token.js"

import TokenContractArtifact from "./target/aztec_token/token-Token.json" with { type: "json" }
import EmailRegistryContractArtifact from "./target/email_registry/email_registry-EmailRegistry.json" with { type: "json" }
import IdentityRegistryContractArtifact from "./target/identity_registry/identity_registry-IdentityRegistry.json" with { type: "json" }
import ObsidionDeployerFPCContractArtifact from "./target/obsidion_deployer_fpc/obsidion_deployer_fpc-ObsidionDeployerFPC.json" with { type: "json" }
import WebauthnModuleContractArtifact from "./target/webauthn/webauthn_authenticator-WebauthnModule.json" with { type: "json" }
import DevModuleContractArtifact from "./target/dev/dev_authenticator-DevModule.json" with { type: "json" }
import AccountEscrowContractArtifact from "./target/account_escrow/account_escrow-AccountEscrow.json" with { type: "json" }
import KernelAccountContractArtifact from "./target/account/kernel_account-KernelAccount.json" with { type: "json" }
export {
    TokenContractArtifact,
    EmailRegistryContractArtifact,
    IdentityRegistryContractArtifact,
    ObsidionDeployerFPCContractArtifact,
    WebauthnModuleContractArtifact,
    DevModuleContractArtifact,
    AccountEscrowContractArtifact,
    KernelAccountContractArtifact,
}