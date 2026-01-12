import { AccountWithSecretKey } from "@aztec/aztec.js/account"
import { ExtendedViemWalletClient } from "@aztec/ethereum/types"
import { ContractName } from "@obsidion/sdk"

export const artifactRegistryURL = "https://registry.obsidion.xyz/artifacts"

export type DeployContractOptions = {
  deployerOfDeployerFPC?: AccountWithSecretKey
  l1Clients?: ExtendedViemWalletClient
  uploadArtifacts?: boolean
  onlyUploadArtifacts?: boolean
  includes?: Exclude<ContractName, "tokenDripper" | "WETH" | "DAI" | "USDC">[]
  deployLocalTokens?: boolean
  tokenAddresses?: {
    USDC: string
    DAI: string
    WETH: string
    tokenDripper: string
  }
}

// type ContractAddressAndArtifactHash = {
//   address: ContractAddressByNetwork
//   artifactHash: string
// }

// // type ContractInfo = {
// //   obsidionDeployerFPC: {
// //     address: ContractAddressByNetwork
// //     artifactHash: string
// //     signingKey: {
// //       testnet: string
// //       mainnet: string
// //     }
// //   }
// //   webauthnModule: ContractAddressAndArtifactHash
// //   devModule: ContractAddressAndArtifactHash
// //   ecdsaR256Module: ContractAddressAndArtifactHash
// //   emailRegistry: ContractAddressAndArtifactHash
// //   identityRegistry: ContractAddressAndArtifactHash
// //   USDC: ContractAddressAndArtifactHash
// //   DAI: ContractAddressAndArtifactHash
// //   WETH: ContractAddressAndArtifactHash
// //   tokenDripper: ContractAddressAndArtifactHash
// //   obsidionAccount: {
// //     artifactHash: string
// //   }
// //   accountEscrow: {
// //     artifactHash: string
// //   }
// // }

// export type ContractInfoByVersion = {
//   [version: string]: ContractInfo
// }

//////////////////////////////// NEW VERSION ///////////////////////////////

// New types for upgradeable contract registry (deployed-contracts2.json)
export type Network = "testnet" | "mainnet" | "sandbox"

export type UpgradeStatus = "scheduled" | "active" | "superseded"

type ContractAddressByNetwork = {
  testnet: string
  mainnet: string
  sandbox: string
}

export type ContractVersion = {
  contractName: keyof ContractRegistry
  version: `${number}.${number}.${number}`
  artifactHash: string
  scheduledAt: number // Unix timestamp when upgrade was scheduled
  upgradeDelay: number // Seconds until effective
  effectiveAt: number // Unix timestamp when it becomes active (scheduledAt + upgradeDelay)
  status: UpgradeStatus
}

export type UpgradeableContract = {
  address: ContractAddressByNetwork
  versions: ContractVersion[] // Sorted by effectiveAt ascending
}

export type UpgradeableContractWithName = {
  contract: UpgradeableContract
  contractName: keyof ContractRegistry
}

export type ContractRegistry = {
  obsidionDeployerFPC: UpgradeableContract
  webauthnModule: UpgradeableContract
  devModule: UpgradeableContract
  ecdsaR256Module: UpgradeableContract
  emailRegistry: UpgradeableContract
  identityRegistry: UpgradeableContract
  USDC: UpgradeableContract
  DAI: UpgradeableContract
  WETH: UpgradeableContract
  tokenDripper: UpgradeableContract
  obsidionAccount: UpgradeableContract
  accountEscrow: UpgradeableContract
}

export type ContractInfo = {
  address: string
  artifactHash: string
  version: string
}

export type ContractInfoWithName = ContractInfo & {
  contractName: keyof ContractRegistry
}

export type VerifyArtifactResult = {
  upToDate: boolean
  currentVersion?: string
  currentArtifactHash?: string
  latestVersion?: string
  latestArtifactHash?: string
}

export type ErrorCode =
  | "NOT_FOUND"
  | "VALIDATION_ERROR"
  | "SERVER_ERROR"
  | "NO_ACTIVE_VERSION"
  | "FILE_ERROR"

export type AppError = {
  message: string
  code: ErrorCode
  statusCode: 400 | 404 | 422 | 500
}
