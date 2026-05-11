/**
 * Type definitions for the unified deployment script
 */

import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import type { ContractName, Network } from "@obsidion/core/types"
import { Fr, Fq } from "@aztec/aztec.js/fields"
import type { ExtendedViemWalletClient } from "@aztec/ethereum/types"

/**
 * Deployable contract names - uses DEFAULT_CONTRACTS constant values to avoid typos
 */
export type DeployableContract =
  | (typeof DEFAULT_CONTRACTS)[keyof typeof DEFAULT_CONTRACTS]
  | "sponsorFPC"

/**
 * Network types supported by the deployment script
 */
export type NetworkType = Network

/**
 * Options for the unified deployment script
 */
export interface DeployOptions {
  // ─────────────────────────────────────────────────────────────
  // Network configuration
  // ─────────────────────────────────────────────────────────────
  /** Target network: sandbox, testnet, or mainnet */
  network: NetworkType
  /** Contract version (e.g., "0.6.0") */
  version: string
  /** Aztec node URL (default: http://localhost:8080 for sandbox) */
  nodeUrl?: string

  // ─────────────────────────────────────────────────────────────
  // Admin account configuration
  // ─────────────────────────────────────────────────────────────
  /** If provided, use existing admin account; otherwise create new */
  adminSecretKey?: Fr
  /** Salt for admin account derivation (default: Fr.ONE) */
  adminSalt?: Fr
  /** Signing key for admin account (default: derived from secret) */
  adminSigningKey?: Fq

  // ─────────────────────────────────────────────────────────────
  // L1 configuration (required for testnet/mainnet)
  // ─────────────────────────────────────────────────────────────
  /** L1 RPC URL for fee bridging */
  l1RpcUrl?: string
  /** Pre-configured L1 wallet client (alternative to mnemonic) */
  l1Clients?: ExtendedViemWalletClient
  /** L1 chain ID (default: 31337 for sandbox, 11155111 for sepolia) */
  l1ChainId?: number
  /** L1 mnemonic for wallet derivation */
  l1Mnemonic?: string
  /** HD derivation index for L1 wallet */
  l1HdIndex?: number

  // ─────────────────────────────────────────────────────────────
  // Contract selection
  // ─────────────────────────────────────────────────────────────
  /**
   * Deploy only these contracts (default: deploy all)
   * Supports comma-separated values: ["emailRegistry", "identityRegistry"]
   */
  includes?: DeployableContract[]
  /**
   * Skip these contracts (takes precedence over includes)
   * Supports comma-separated values: ["USDC", "DAI", "WETH"]
   */
  excludes?: DeployableContract[]
  /** Force redeploy even if contract already exists (default: false) */
  forceRedeploy?: boolean
  /** Deploy L1 bridge contracts (default: false, uses existing from registry) */
  deployL1?: boolean

  // ─────────────────────────────────────────────────────────────
  // L1 Bridge configuration
  // ─────────────────────────────────────────────────────────────
  /** L1 ObsidionTokenPortal address for the L2 bridge constructor.
   *  If not set, deploys bridge with EthAddress.ZERO (drip-only mode). */
  portalAddress?: string

  // ─────────────────────────────────────────────────────────────
  // Token configuration
  // ─────────────────────────────────────────────────────────────
  /**
   * Use pre-deployed token addresses instead of deploying new ones
   * Useful when tokens are deployed by external parties
   */
  tokenAddresses?: {
    USDC?: string
    DAI?: string
    WETH?: string
  }
  /** Override the computed SponsoredFPC address for bootstrapping (e.g. Aztec team's announced address) */
  sponsoredFpcAddress?: string
  /** Deploy local test tokens (default: false) */
  deployLocalTokens?: boolean
  /** Deploy specific tokens (e.g., ["USDC", "DAI"]) — overrides deployLocalTokens */
  deployTokens?: string[]

  // ─────────────────────────────────────────────────────────────
  // ObsidionFPC configuration
  // ─────────────────────────────────────────────────────────────
  /** Operator private key (32-byte hex string) for ObsidionFPC Grumpkin Schnorr keypair.
   *  Also reads from OBSIDION_FPC_OPERATOR_KEY env var if not provided. */
  operatorPrivateKey?: string

  // ─────────────────────────────────────────────────────────────
  // Environment-specific
  // ─────────────────────────────────────────────────────────────
  /** Google OAuth client ID for email registry */
  googleClientId?: string
  /** Backend URL for email registry */
  backendUrl?: string
  /** Timeout for transactions in seconds */
  timeout?: number

  // ─────────────────────────────────────────────────────────────
  // Sandbox L1 deployment
  // ─────────────────────────────────────────────────────────────
  /** L1 address to receive minted test USDC + ETH for gas on sandbox.
   *  Can be an Anvil test account or an external wallet (e.g., Rabby). */
  depositorAddress?: string

  // ─────────────────────────────────────────────────────────────
  // Registry configuration
  // ─────────────────────────────────────────────────────────────
  /** Path to deployed-contracts.json registry file */
  registryPath?: string

  // ─────────────────────────────────────────────────────────────
  // Paylink recompilation (offline, no on-chain txs)
  // ─────────────────────────────────────────────────────────────
  /**
   * Recompile paylink contracts with addresses from the registry for the target network,
   * then regenerate the auto-gen class id snapshot in @obsidion/core/constants. Runs the
   * full chain: refreshZkJwtVkeyHash → patchAndCompilePaylinks(allFour) →
   * refreshPaylinkClassIdSnapshot. No wallet, PXE, or on-chain transactions needed.
   * Useful when switching networks where artifacts become stale due to hardcoded addresses.
   */
  recompilePaylinks?: boolean

  /**
   * Skip the post-deploy auto-refresh of paylink class ids that normally fires
   * when USDC or emailRegistry is redeployed. Operator override only — leaving
   * stale class ids in @obsidion/core/constants will break paylink-email
   * assertions in mobile + email-registry until manually regenerated.
   */
  allowStalePaylinkClassIds?: boolean
}

/**
 * Result of a contract deployment
 */
export interface DeploymentResult {
  contractName: DeployableContract
  address: string
  artifactHash: string
  skipped: boolean
  reason?: string
}

/**
 * Summary of all deployments
 */
export interface DeploymentSummary {
  network: NetworkType
  version: string
  adminAccount: string
  results: DeploymentResult[]
  errors: Array<{ contractName: string; error: string }>
}

/**
 * Structure for deployed-contracts.json entries
 */
export interface ContractAddressByNetwork {
  testnet: string
  mainnet: string
  sandbox: string
}

export interface ContractAddressAndArtifactHash {
  address: ContractAddressByNetwork
  artifactHash: string
}

export interface ContractInfoByVersion {
  [version: string]: {
    [contractName: string]: ContractAddressAndArtifactHash | { artifactHash: string }
  }
}
