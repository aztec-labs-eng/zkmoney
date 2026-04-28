import { ContractArtifact } from "@aztec/stdlib/abi"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { ContractServiceOptions, ContractName } from "./types.js"
import { DEFAULT_CONTRACTS } from "./constants.js"

// NOTE: account/ and account_modules/* are excluded from the build
// (`scripts/build_contracts.sh -e account_modules account`), so those artifact
// JSONs never exist in CI. Their imports are removed here; callers that ask
// for webauthnModule / devModule / ecdsaK256Module / mpkJwtRecoveryModule /
// autoShielder / obsidionAccount will fall through `getHardcodedArtifact` and
// get an artifact from the PXE cache or the remote artifact registry instead.
import EmailRegistryContractArtifactJson from '../artifacts/target/email_registry/email_registry-EmailRegistry.json' with { type: 'json' };
import IdentityRegistryContractArtifactJson from '../artifacts/target/identity_registry/identity_registry-IdentityRegistry.json' with { type: 'json' };
import ObsidionTokenContractArtifactJson from '../artifacts/target/obsidion_token/obsidion_token-ObsidionToken.json' with { type: 'json' };
import SponsorFPCContractArtifactJson from '../artifacts/target/sponsor_fpc/sponsor_fpc-SponsorFPC.json' with { type: 'json' };
import FPCContractArtifactJson from '../artifacts/target/fpc_contract/fpc_contract-FPC.json' with { type: 'json' };
import ObsidionTokenBridgeArtifactJson from '../artifacts/target/token_bridge/obsidion_token_bridge-ObsidionTokenBridge.json' with { type: 'json' };
import ObsidionFPCContractArtifactJson from '../artifacts/target/obsidion_fpc/obsidion_fpc-ObsidionFPC.json' with { type: 'json' };
import ObsidionAccountAlphaArtifactJson from '../artifacts/target/alpha_account/obsidion_alpha_account-ObsidionAccountAlpha.json' with { type: 'json' };
import ObsidionAccountAlphaTestArtifactJson from '../artifacts/target/alpha_account_test/obsidion_alpha_account_test-ObsidionAccountAlphaTest.json' with { type: 'json' };
import PaylinkDirectContractArtifactJson from '../artifacts/target/paylink_direct/paylink_direct-PaylinkDirect.json' with { type: 'json' };
import PaylinkEmailContractArtifactJson from '../artifacts/target/paylink_email/paylink_email-PaylinkEmail.json' with { type: 'json' };
import PaylinkTwitterContractArtifactJson from '../artifacts/target/paylink_twitter/paylink_twitter-PaylinkTwitter.json' with { type: 'json' };
import PaylinkZKPNameContractArtifactJson from '../artifacts/target/paylink_zkp_name/paylink_zkp_name-PaylinkZKPName.json' with { type: 'json' };

// import {TokenContractArtifact} from '@defi-wonderland/aztec-standards/current/artifacts/Token.js' with { type: 'json' };
// import {DripperContractArtifact} from '@defi-wonderland/aztec-standards/current/artifacts/Dripper.js' with { type: 'json' };

// export const isContractArtifact = (obj: any): obj is ContractArtifact => {
//   return obj && typeof obj === "object" && "functions" in obj && "name" in obj
// }

// export const getHardcodedArtifact = async (contract: ContractName, options?: ArtifactOptions) => {
//   const dirPath = options?.dirPath || "../../../src/artifacts/target"
//   let artifactJson = null

//   if (contract === DEFAULT_CONTRACTS.obsidionAccount) {
//     artifactJson = await dynamicImport(`${dirPath}/account/obsidion_account-ObsidionAccount.json`)
//   }
//   if (contract === DEFAULT_CONTRACTS.obsidionDeployerFPC) {
//     console.log("loading obsidion deployer fpc artifact")
//     artifactJson = await dynamicImport(
//       `${dirPath}/obsidion_deployer_fpc/obsidion_deployer_fpc-ObsidionDeployerFPC.json`,
//     )
//   }
//   if (contract === DEFAULT_CONTRACTS.webauthnModule) {
//     artifactJson = await dynamicImport(
//       `${dirPath}/webauthn/webauthn_authenticator-WebauthnModule.json`,
//     )
//   }
//   if (contract === DEFAULT_CONTRACTS.devModule) {
//     artifactJson = await dynamicImport(`${dirPath}/dev/dev_authenticator-DevModule.json`)
//   }
//   if (contract === DEFAULT_CONTRACTS.ecdsaR256Module) {
//     artifactJson = await dynamicImport(
//       `${dirPath}/ecdsa-r256/ecdsa_r256_authenticator-EcdsaR256Module.json`,
//     )
//   }
//   if (contract === DEFAULT_CONTRACTS.emailRegistry) {
//     artifactJson = await dynamicImport(
//       `${dirPath}/email_registry/email_registry-EmailRegistry.json`,
//     )
//   }
//   if (contract === DEFAULT_CONTRACTS.identityRegistry) {
//     artifactJson = await dynamicImport(
//       `${dirPath}/identity_registry/identity_registry-IdentityRegistry.json`,
//     )
//   }
//   if (
//     contract === DEFAULT_CONTRACTS.USDC ||
//     contract === DEFAULT_CONTRACTS.DAI ||
//     contract === DEFAULT_CONTRACTS.WETH
//   ) {
//     if (options?.useLocalArtifactForToken) {
//       console.log("using local artifact for token")
//       artifactJson = await dynamicImport(`${dirPath}/wonderland_token/token_contract-Token.json`)
//     } else {
//       return (await import(`@defi-wonderland/aztec-standards/current/artifacts/Token.js`))
//         .TokenContractArtifact as ContractArtifact
//     }
//   }
//   if (contract === DEFAULT_CONTRACTS.tokenDripper) {
//     if (options?.useLocalArtifactForToken) {
//       artifactJson = await dynamicImport(`${dirPath}/dripper/dripper-Dripper.json`)
//     } else {
//       return (await import(`@defi-wonderland/aztec-standards/current/artifacts/Dripper.js`))
//         .DripperContractArtifact as ContractArtifact
//     }
//   }
//   if (contract === DEFAULT_CONTRACTS.accountEscrow) {
//     artifactJson = await dynamicImport(
//       `${dirPath}/account_escrow/account_escrow-AccountEscrow.json`,
//     )
//   }

//   return loadContractArtifact(artifactJson as NoirCompiledContract)
// }

// const dynamicImport = async (path: string) => {
//   // return await import(/* @vite-ignore */ path)
// }

export const isContractArtifact = (obj: any): obj is ContractArtifact => {
  return obj && typeof obj === "object" && "functions" in obj && "name" in obj
}

export const getHardcodedArtifact = async (contract: ContractName, options?: ContractServiceOptions) => {
  const dirPath = options?.dirPath || "../../../src/artifacts/target"
  let artifactJson = null

  // obsidionAccount / webauthnModule / devModule / ecdsaK256Module /
  // mpkJwtRecoveryModule / autoShielder — their source dirs are in the
  // build-contracts exclusion list and their JSON artifacts are not shipped.
  // Callers that request these contract names must source the artifact from
  // another channel (PXE cache / artifact registry).
  if (contract === DEFAULT_CONTRACTS.emailRegistry) {
      artifactJson = EmailRegistryContractArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.identityRegistry) {
    artifactJson = IdentityRegistryContractArtifactJson
  }
  if (
    contract === DEFAULT_CONTRACTS.USDC ||
    contract === DEFAULT_CONTRACTS.DAI ||
    contract === DEFAULT_CONTRACTS.WETH
  ) {
    // if (options?.useLocalArtifactForToken) {
    //   console.log("using local artifact for token")
      artifactJson = ObsidionTokenContractArtifactJson
    // } else {
      // return (await import(`@defi-wonderland/aztec-standards/current/artifacts/Token.js`))
      //   .TokenContractArtifact as ContractArtifact
      // return TokenContractArtifact as ContractArtifact
    // }
  }
  if (contract === DEFAULT_CONTRACTS.sponsorFPC) {
    artifactJson = SponsorFPCContractArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.sponsorFPC) {
    artifactJson = SponsorFPCContractArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.fpcContract) {
    artifactJson = FPCContractArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.obsidionTokenBridge) {
    artifactJson = ObsidionTokenBridgeArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.obsidionAccountAlpha) {
    artifactJson = ObsidionAccountAlphaArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.obsidionAccountAlphaTest) {
    artifactJson = ObsidionAccountAlphaTestArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.paylinkDirect) {
    artifactJson = PaylinkDirectContractArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.paylinkEmail) {
    artifactJson = PaylinkEmailContractArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.paylinkTwitter) {
    artifactJson = PaylinkTwitterContractArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.paylinkZKPName) {
    artifactJson = PaylinkZKPNameContractArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.obsidionFPC) {
    artifactJson = ObsidionFPCContractArtifactJson
  }

  return loadContractArtifact(artifactJson as NoirCompiledContract)
}

