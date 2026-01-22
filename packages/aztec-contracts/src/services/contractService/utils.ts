import { ContractArtifact } from "@aztec/stdlib/abi"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractServiceOptions, ContractName, NetworkType } from "./types.js"
import { DEFAULT_CONTRACTS, CONTRACT_SERVICE_VERSION } from "./constants.js"

// Import hardcoded addresses
import hardcodedAddressesJson from "./hardcoded-address.json" with { type: "json" }

// import ObsidionAccountContractArtifactJson from '../../artifacts/target/account/obsidion_account-ObsidionAccount.json' with { type: 'json' };
// @ts-ignore
import ObsidionAccountContractArtifactJson from '../../artifacts/target/account/obsidion_account-ObsidionAccount.json' with { type: 'json' };
import ObsidionDeployerFPCContractArtifactJson from '../../artifacts/target/obsidion_deployer_fpc/obsidion_deployer_fpc-ObsidionDeployerFPC.json' with { type: 'json' };
import WebauthnModuleContractArtifactJson from '../../artifacts/target/webauthn/webauthn_authenticator-WebauthnModule.json' with { type: 'json' };
import DevModuleContractArtifactJson from '../../artifacts/target/dev/dev_authenticator-DevModule.json' with { type: 'json' };
import MpkJwtRecoveryModuleContractArtifactJson from '../../artifacts/target/mpkjwt/mpk_jwt_recovery_module-MpkJwtRecoveryModule.json' with { type: 'json' };
import AutoShielderContractArtifactJson from '../../artifacts/target/auto_shielder/auto_shielder-AutoShielder.json' with { type: 'json' };
import EcdsaK256ModuleContractArtifactJson from '../../artifacts/target/ecdsa-k256/ecdsa_k256_authenticator-EcdsaK256Module.json' with { type: 'json' };
import EmailRegistryContractArtifactJson from '../../artifacts/target/email_registry/email_registry-EmailRegistry.json' with { type: 'json' };
import IdentityRegistryContractArtifactJson from '../../artifacts/target/identity_registry/identity_registry-IdentityRegistry.json' with { type: 'json' };
import TokenContractArtifactJson from '../../artifacts/target/wonderland_token/token_contract-Token.json' with { type: 'json' };
import DripperContractArtifactJson from '../../artifacts/target/dripper/dripper-Dripper.json' with { type: 'json' };
import SendToEmailContractArtifactJson from '../../artifacts/target/send_to_email/send_to_email-SendToEmail.json' with { type: 'json' };
import SponsorFPCContractArtifactJson from '../../artifacts/target/sponsor_fpc/sponsor_fpc-SponsorFPC.json' with { type: 'json' };
import FPCContractArtifactJson from '../../artifacts/target/fpc_contract/fpc_contract-FPC.json' with { type: 'json' };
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

export interface HardcodedAddressData {
  address: AztecAddress
  artifactHash: string
  signingKey?: string
}

/**
 * Get hardcoded addresses from the local JSON file
 * @param network - The network type (testnet, sandbox, mainnet)
 * @param version - The version to look up (defaults to CONTRACT_SERVICE_VERSION)
 * @returns A map of contract names to their hardcoded address data
 */
export const getHardcodedAddresses = (
  network: NetworkType,
  version: string = CONTRACT_SERVICE_VERSION,
): Map<ContractName, HardcodedAddressData> => {
  const result = new Map<ContractName, HardcodedAddressData>()
  const versionData = (hardcodedAddressesJson as Record<string, any>)[version]

  if (!versionData) {
    console.warn(`No hardcoded addresses found for version ${version}`)
    return result
  }

  for (const [contractName, contractData] of Object.entries(versionData)) {
    const data = contractData as any
    const rawAddress = data.address?.[network]

    if (rawAddress && typeof rawAddress === "string" && rawAddress !== "") {
      try {
        result.set(contractName as ContractName, {
          address: AztecAddress.fromString(rawAddress),
          artifactHash: data.artifactHash || "",
          signingKey: data.signingKey?.[network],
        })
      } catch (error) {
        console.error(`Error parsing hardcoded address for ${contractName}:`, error)
      }
    } else if (data.artifactHash) {
      // For contracts without addresses (like obsidionAccount), still store the artifactHash
      result.set(contractName as ContractName, {
        address: AztecAddress.ZERO,
        artifactHash: data.artifactHash,
      })
    }
  }

  return result
}

export const getHardcodedArtifact = async (contract: ContractName, options?: ContractServiceOptions) => {
  const dirPath = options?.dirPath || "../../../src/artifacts/target"
  let artifactJson = null

  if (contract === DEFAULT_CONTRACTS.obsidionAccount) {
    artifactJson = ObsidionAccountContractArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.obsidionDeployerFPC) {
      artifactJson = ObsidionDeployerFPCContractArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.webauthnModule) {
    artifactJson = WebauthnModuleContractArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.devModule) {
    artifactJson = DevModuleContractArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.ecdsaK256Module) {
    artifactJson = EcdsaK256ModuleContractArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.mpkJwtRecoveryModule) {
    artifactJson = MpkJwtRecoveryModuleContractArtifactJson
  }
  if (contract === DEFAULT_CONTRACTS.autoShielder) {
    artifactJson = AutoShielderContractArtifactJson
  }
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
      artifactJson = TokenContractArtifactJson
    // } else {
      // return (await import(`@defi-wonderland/aztec-standards/current/artifacts/Token.js`))
      //   .TokenContractArtifact as ContractArtifact
      // return TokenContractArtifact as ContractArtifact
    // }
  }
  if (contract === DEFAULT_CONTRACTS.tokenDripper) {
    // if (options?.useLocalArtifactForToken) {
      artifactJson = DripperContractArtifactJson
    // } else {
      // return (await import(`@defi-wonderland/aztec-standards/current/artifacts/Dripper.js`))
      //   .DripperContractArtifact as ContractArtifact
      // return DripperContractArtifact as ContractArtifact
    // }
  }
  if (contract === DEFAULT_CONTRACTS.sendToEmail) {
    artifactJson = SendToEmailContractArtifactJson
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

  return loadContractArtifact(artifactJson as NoirCompiledContract)
}

