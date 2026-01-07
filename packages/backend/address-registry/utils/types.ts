import { AccountWithSecretKey } from "@aztec/aztec.js/account"
import { ExtendedViemWalletClient } from "@aztec/ethereum/types"
import { ContractName } from "@obsidion/sdk"

const artifactRegistryURL = "https://registry.obsidion.xyz/artifacts"

type DeployContractOptions = {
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

type ContractAddressByNetwork = {
  testnet: string
  mainnet: string
}

type ContractAddressAndArtifactHash = {
  address: ContractAddressByNetwork
  artifactHash: string
}

type ContractInfo = {
  obsidionDeployerFPC: {
    address: ContractAddressByNetwork
    artifactHash: string
    signingKey: {
      testnet: string
      mainnet: string
    }
  }
  webauthnModule: ContractAddressAndArtifactHash
  devModule: ContractAddressAndArtifactHash
  ecdsaR256Module: ContractAddressAndArtifactHash
  emailRegistry: ContractAddressAndArtifactHash
  identityRegistry: ContractAddressAndArtifactHash
  USDC: ContractAddressAndArtifactHash
  DAI: ContractAddressAndArtifactHash
  WETH: ContractAddressAndArtifactHash
  tokenDripper: ContractAddressAndArtifactHash
  obsidionAccount: {
    artifactHash: string
  }
  accountEscrow: {
    artifactHash: string
  }
}

export type ContractInfoByVersion = {
  [version: string]: ContractInfo
}

//////////////////////////////// NEW VERSION ///////////////////////////////

// New types for upgradeable contract registry (deployed-contracts2.json)
export type Network = "testnet" | "mainnet" | "sandbox"

export type UpgradeStatus = "scheduled" | "active" | "superseded"

export type ContractVersion = {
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
