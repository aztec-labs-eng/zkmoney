import { execFileSync } from "child_process"
import { createHash } from "crypto"
import { existsSync, readFileSync } from "fs"
import { resolve } from "path"
import { atomicWrite } from "./lib/atomicWrite.js"
import { fileURLToPath } from "url"
import { parseArgs } from "util"
import { extractSharedAddresses, L1_ADDRESS, type SharedAddresses } from "./sharedAddresses.js"
import {
  type OxideSandboxOutputs,
  type SandboxBridgeOutputs,
  deploymentBridges,
  sandboxDeployment,
  sandboxManifest,
  sandboxTuple,
  skyOutputs,
} from "./sandboxManifest.js"
import {
  SANDBOX_GOLDEN_TICKET_THRESHOLD,
  accountServiceSandboxEnv,
  envFile,
} from "./sandboxEnvFiles.js"
import {
  assertSandboxRegistrationPricing,
  SANDBOX_REGISTRATION_EARNED_MIN,
  SANDBOX_REGISTRATION_FEE,
  SANDBOX_REGISTRATION_MIN,
  type SandboxRegistrationAmounts,
} from "./sandboxRegistration.js"
import { getSchnorrAccountContractAddress } from "@aztec-labs/accounts/schnorr"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { ContractInitializationStatus } from "@aztec-labs/aztec.js/wallet"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { deployL1Contract } from "@aztec-labs/ethereum/deploy-l1-contract"
import type { ExtendedViemWalletClient } from "@aztec-labs/ethereum/types"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import {
  SponsoredFPCContract,
  SponsoredFPCContractArtifact,
} from "@aztec-labs/noir-contracts.js/SponsoredFPC"
import {
  CONTRACT_SERVICE_VERSION,
  DEFAULT_CONTRACTS,
  REGISTRATION_ASK_DEPOSIT_TOTAL,
  SANDBOX_CLAIM_FPC_PASSWORD,
  SERVICE_PORTS,
} from "@obsidion/core/constants"
import {
  BroadcasterContract,
  getBroadcasterArtifact,
  getHardcodedArtifact,
} from "@obsidion/contracts"
import {
  claimFpcPasswordHash,
  getClaimFpcInstance,
  getSponsoredFPCInstance,
  type getSponsoredFeePaymentMethod,
} from "@obsidion/sdk"
import { createAztecDeploymentWallet } from "./sandboxDeploymentWallet.js"
import { deploySkyBridge, type SkyBridge } from "./lib/sandboxSky.js"
import { readForkSky, skyVariables, wardDevAccounts } from "./lib/sandboxFork.js"
import { deployVaults, readSandboxVaults, type SandboxVault } from "./lib/sandboxHoldings.js"
import {
  deployMultiStep,
  deployMultiStepContracts,
  mainnetExternals,
} from "./lib/sandboxMultiStep.js"
import { MULTI_STEP_KEY, vaultFeature, vaultFeatureKey } from "./lib/holdingFeatures.js"
import { WETH_DEPOSIT_SWEEP_TIP, WETH_ROW, deployWethBridge } from "./lib/sandboxWeth.js"
import {
  ACCOUNT_SERVICE_ENV_PATH,
  ETHERPLAN_STATE_DIR,
  MOCK_TEE_ENV_PATH,
  RELAYER_ENV_PATH,
  REPO_ROOT,
  RESOLVER_ENV_PATH,
  SANDBOX_MANIFEST_PATH,
} from "./sandboxPaths.js"
export { createAztecDeploymentWallet }
import {
  DepositSubsidyAbi,
  MockV3AggregatorAbi,
  MockV3AggregatorBytecode,
  NamePortalAbi,
  MintableTokenAbi,
  MintableTokenBytecode,
  StablecoinWithdrawalSubsidyAbi,
} from "@obsidion/l1-contracts/artifacts.js"
import {
  MockCertManagerAbi,
  MockCertManagerBytecode,
  MockNitroValidatorAbi,
  MockNitroValidatorBytecode,
} from "@oxide/l1-contracts/artifacts.js"
import {
  MockCurve3PoolAbi,
  MockCurve3PoolBytecode,
  MockUniswapV2PairAbi,
  MockUniswapV2PairBytecode,
  MockUniversalRouterAbi,
  MockUniversalRouterBytecode,
  MockWETH9Abi,
  MockWETH9Bytecode,
  deploySwapEscrowFactory,
} from "@obsidion/l1-contracts/swap_on_withdraw.js"
import {
  ADD_PASSKEY_SWEEP_FEE,
  DEPOSIT_SWEEP_FEE,
  REGISTRATION_SWEEP_FEE,
  type SIPAFactories,
  addForwardingTableRow,
  defaultSweepGasCeilings,
  deployAccountMetadataRegistry,
  deployAddPasskeySIPAFactory,
  deployDepositSIPAFactory,
  deployForwardingTable,
  deployNameRegistry,
  deployOxideAccountFactory,
  deployOperationExecutor,
  deployOxidePaymaster,
  deployPlainWithdrawalExecutor,
  deployRegistrationSIPAFactory,
  deployStablecoinWithdrawalExecutor,
  deployStablecoinWithdrawalSubsidy,
  deployNamePortal,
  deployRegistrationController,
  deployResolverVerifierAndZkTranscriptLib,
  deploySIPAResolver,
  deployDepositSubsidy,
  readSIPAImplementations,
} from "@obsidion/l1-contracts/deploy/index.js"
import { readSIPAImplementation } from "@obsidion/l1-contracts/sipa_factory.js"
import { setRegistrationFactory } from "@obsidion/l1-contracts/registration_controller.js"
import {
  deployFrozenDepositsRefundVerifier,
  deployFrozenNotesRefundVerifier,
  deployPortalFactory,
  deployProverSubsidy,
  deployTeeRegistry,
  deployUnprocessedDepositRefundVerifier,
} from "@oxide/l1-contracts/deploy/index.js"
import { fundPaymaster } from "@obsidion/l1-contracts/paymaster.js"
import {
  readResolverOperator,
  setResolverOperator,
} from "@obsidion/l1-contracts/account_metadata_registry.js"
import {
  updateAccountMetadataRegistry,
  updateRegistrationController,
  updateResolver,
} from "@obsidion/l1-contracts/name_registry.js"
import type { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"
import { type PortalArgs, PortalFactoryContract } from "@oxide/l1-contracts/portal_factory.js"
import { deployCanonicalEntryPoint } from "@obsidion/sdk/test"
import { deriveSchnorrSigningKey } from "@oxide/oxide-client/account_keys.js"
import {
  predictOxideTokenInstanceWithArtifact,
  publishAndLockOxideTokenWithArtifact,
  readOxideTokenImmutables,
} from "@oxide/oxide-client/token_registration.js"
import { hashPcr0 } from "@oxide/oxide-lib/attestation/pcr0.js"
import {
  createPublicClient,
  createWalletClient,
  erc20Abi,
  getContract,
  http,
  parseEther,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"

const L2_ADDRESS = /^0x[0-9a-fA-F]{64}$/

export const DEFAULT_L1_RPC_URL = "http://localhost:8545"
export const DEFAULT_AZTEC_NODE_URL = "http://localhost:8080"
const DEFAULT_CHAIN_ID = "31337"
const DEFAULT_ENTRY_POINT = "0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108"
const DEFAULT_RELAYER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
const DEFAULT_DOMAIN_OWNER_KEY =
  "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a"
const DEFAULT_PAYMASTER_SIGNER_KEY =
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a"
const DEFAULT_BUNDLER_KEY = "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6"
/**
 * Stand-in FPC funder: the forwarding table's beneficiary, which the registration fee pays. Anvil account 1, unused by
 * any other sandbox role.
 */
const DEFAULT_FEE_BENEFICIARY = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
/** The plain withdrawal executor's `FEE()`: 0.1 DAI, the devnext figure. */
const DEFAULT_WITHDRAWAL_FEE = "100000000000000000"
const feeBeneficiary = () =>
  env("OXIDE_SANDBOX_FEE_BENEFICIARY", DEFAULT_FEE_BENEFICIARY) as Address
/** Anvil mines just after accepting a tx; a receipt missed on the first check would wait viem's default 4s poll. */
export const anvilPublicClient = (l1RpcUrl: string, opts: { ccipRead?: false } = {}) =>
  createPublicClient({ chain: foundry, transport: http(l1RpcUrl), pollingInterval: 100, ...opts })

/** The relayer's cut each registration sweep pays: the sweep tip of the table's registration row. */
const registrationSweepFee = () =>
  BigInt(env("OXIDE_SANDBOX_REGISTRATION_SWEEP_FEE", String(REGISTRATION_SWEEP_FEE)))

const registrationScheduleMin = () =>
  BigInt(env("OXIDE_SANDBOX_REGISTRATION_MIN", String(SANDBOX_REGISTRATION_MIN)))
const registrationScheduleFee = () =>
  BigInt(env("OXIDE_SANDBOX_REGISTRATION_FEE", String(SANDBOX_REGISTRATION_FEE)))
const registrationEarnedMin = () =>
  BigInt(env("OXIDE_SANDBOX_REGISTRATION_EARNED_MIN", String(SANDBOX_REGISTRATION_EARNED_MIN)))
const registrationEarnedFee = () => registrationSweepFee()
const registrationAsk = () =>
  BigInt(env("OXIDE_SANDBOX_REGISTRATION_ASK", String(REGISTRATION_ASK_DEPOSIT_TOTAL.standard)))
const registrationEarnedAsk = () =>
  BigInt(
    env("OXIDE_SANDBOX_REGISTRATION_EARNED_ASK", String(REGISTRATION_ASK_DEPOSIT_TOTAL.earned_tag)),
  )

/** The env-resolved schedules and asks the pricing check is built from. */
const registrationAmounts = (): SandboxRegistrationAmounts => ({
  min: registrationScheduleMin(),
  fee: registrationScheduleFee(),
  ask: registrationAsk(),
  earnedMin: registrationEarnedMin(),
  sweepFee: registrationEarnedFee(),
  earnedAsk: registrationEarnedAsk(),
})

/** Refuses a registration schedule every sweep would revert on, or one whose floor outgrew the asked deposit. */
function checkRegistrationPricing(): void {
  const registrationFee = registrationScheduleFee()
  if (registrationFee < registrationSweepFee()) {
    throw new Error(
      `registration schedule fee ${registrationFee} is below the registration sweep fee ${registrationSweepFee()}; ` +
        "every registration sweep would revert with RegistrationController__FeeBelowRelayerFee",
    )
  }
  assertSandboxRegistrationPricing(registrationAmounts())
}

const DEFAULT_RESOLVER_L2_ACCOUNT_SECRET =
  "0x1111111111111111111111111111111111111111111111111111111111111111"
const DEFAULT_RESOLVER_L2_ACCOUNT_SALT =
  "0x2222222222222222222222222222222222222222222222222222222222222222"
// The resolver-circuit private key: its derived public key is what gets registered as the resolver
// record's stealthPublicKey, and this exact key is what gets written to the resolver-service's
// OXIDE_RESOLVER_PRIVATE_KEY env var — one keypair, so the gateway always proves with the key the
// Registry actually has on file for this resolver.
const DEFAULT_RESOLVER_PRIVATE_KEY =
  "0xf623912686577ff1637a96581f2954966a96a8b4bc5710bb4ff52ff70af524b7"
// Portal caps in RAW token units, so they have to use the decimals of the token they gate —
// the sandbox DAI, which is 18-dp (the L2 OxideToken mirrors it below). At a 6-dp scale the global cap
// came to 5e11 raw units, a fraction of a single token, and every realistic deposit reverted
// `Caps__GlobalLimitSurpassed`. 1 token/s, 500k global.
const ONE_TOKEN = 10n ** 18n
export const CAPS_RATE = ONE_TOKEN
export const CAPS_GLOBAL_LIMIT = 500_000n * ONE_TOKEN
/** Each portal's `TX_AMOUNT_CAP` and its L2 token's `maxNoteAmount`. Mirrors staging. */
export const SANDBOX_TX_AMOUNT_CAP = 5166n * ONE_TOKEN

// PCR0 for the sandbox's MockNitroValidator-backed TEE registration path. Sha384's 48-byte output
// matches the enclave-attestation PCR0 slot exactly; this is the single source of truth the
// manifest carries — the mock enclave reads it from there and each TeeRegistry is deployed for its
// hash (a mismatch fails registration with UnapprovedTEEPcr0).
const LOCAL_DEV_PCR0 = createHash("sha384").update("oxide-sandbox-pcr0").digest()

/** The 48-byte PCR0 a hex string names, with or without its 0x. */
export function pcr0Bytes(hex: string): Buffer {
  const pcr0 = Buffer.from(hex.replace(/^0x/i, ""), "hex")
  if (pcr0.length !== 48) throw new Error(`PCR0 ${JSON.stringify(hex)} is not 48 bytes`)
  return pcr0
}

type RequiredSpec = {
  env: string
  field: string
  pattern: RegExp
}

const REQUIRED: RequiredSpec[] = [
  { env: "OXIDE_SANDBOX_TOKEN", field: "token", pattern: L1_ADDRESS },
  { env: "OXIDE_SANDBOX_REGISTRY", field: "nameRegistry", pattern: L1_ADDRESS },
  { env: "OXIDE_SANDBOX_ACCOUNT_FACTORY", field: "accountFactory", pattern: L1_ADDRESS },
  { env: "OXIDE_SANDBOX_PAYMASTER", field: "paymaster", pattern: L1_ADDRESS },
  { env: "OXIDE_SANDBOX_DEPOSIT_SIPA_FACTORY", field: "depositSIPAFactory", pattern: L1_ADDRESS },
  {
    env: "OXIDE_SANDBOX_REGISTRATION_SIPA_FACTORY",
    field: "registrationSIPAFactory",
    pattern: L1_ADDRESS,
  },
  {
    env: "OXIDE_SANDBOX_ADD_PASSKEY_SIPA_FACTORY",
    field: "addPasskeySIPAFactory",
    pattern: L1_ADDRESS,
  },
  {
    env: "OXIDE_SANDBOX_RESOLVER_PROOF_VERIFIER",
    field: "resolverProofVerifier",
    pattern: L1_ADDRESS,
  },
  { env: "OXIDE_SANDBOX_PORTAL", field: "portal", pattern: L1_ADDRESS },
  { env: "OXIDE_SANDBOX_FORWARDING_TABLE", field: "forwardingTable", pattern: L1_ADDRESS },
  { env: "OXIDE_SANDBOX_DEPOSIT_SUBSIDY", field: "depositSubsidy", pattern: L1_ADDRESS },
  { env: "OXIDE_SANDBOX_WITHDRAWAL_SUBSIDY", field: "withdrawalSubsidy", pattern: L1_ADDRESS },
  { env: "OXIDE_SANDBOX_PROVER_SUBSIDY", field: "proverSubsidy", pattern: L1_ADDRESS },
  {
    env: "OXIDE_SANDBOX_PLAIN_WITHDRAWAL_EXECUTOR",
    field: "plainWithdrawalExecutor",
    pattern: L1_ADDRESS,
  },
  {
    env: "OXIDE_SANDBOX_STABLECOIN_WITHDRAWAL_EXECUTOR",
    field: "stablecoinWithdrawalExecutor",
    pattern: L1_ADDRESS,
  },
  {
    env: "OXIDE_SANDBOX_STABLECOIN_WITHDRAWAL_SUBSIDY",
    field: "stablecoinWithdrawalSubsidy",
    pattern: L1_ADDRESS,
  },
  { env: "OXIDE_SANDBOX_L2_TOKEN", field: "l2Token", pattern: L2_ADDRESS },
  { env: "OXIDE_SANDBOX_L2_BROADCASTER", field: "l2Broadcaster", pattern: L2_ADDRESS },
  // Required (not optionalAddress like certManager/the refund verifiers): a roll adopts the
  // MockNitroValidator from the manifest and deploys its TeeRegistry against it.
  { env: "OXIDE_SANDBOX_NITRO_VALIDATOR", field: "nitroValidator", pattern: L1_ADDRESS },
  // Required: the relayer's manifest parse hard-requires the entry's operationExecutor, and its
  // L1-operations submitter sends sweep/finalization txs TO it — a manifest without one kills the
  // relayer at boot.
  {
    env: "OXIDE_SANDBOX_OPERATION_EXECUTOR",
    field: "operationExecutor",
    pattern: L1_ADDRESS,
  },
  // Required: registration sweeps resolve the payment policy via registry.registrationController(),
  // so a sandbox without a blessed controller cannot register at all. An env set that predates the
  // controller fails the adoption gate and falls back to a fresh deploy.
  {
    env: "OXIDE_SANDBOX_REGISTRATION_CONTROLLER",
    field: "registrationController",
    pattern: L1_ADDRESS,
  },
  // Required: the CCIP `resolve` target moved off the registry onto a swappable Resolver module, so
  // an env set without one resolves nothing.
  { env: "OXIDE_SANDBOX_SIPA_RESOLVER", field: "sipaResolver", pattern: L1_ADDRESS },
  // Required: user records and resolver-operator entries live here, not on the NameRegistry. An env
  // set that predates the split fails the adoption gate and falls back to a fresh deploy.
  {
    env: "OXIDE_SANDBOX_ACCOUNT_METADATA_REGISTRY",
    field: "accountMetadataRegistry",
    pattern: L1_ADDRESS,
  },
]

export type { OxideSandboxOutputs }

/** The forwarding-table row keys. DAI is the fee token's row. */
const DAI_ROW = "dai"
const SKY_ROW = "susds"
/** The sUSDS row's deposit fee to the beneficiary, in sUSDS units: 0.01 sUSDS. */
const SKY_DEPOSIT_BENEFICIARY_FEE = () =>
  BigInt(env("OXIDE_SANDBOX_SKY_BENEFICIARY_FEE", String(10n ** 16n)))

/** Lists the sUSDS row for deposit SIPAs only: sUSDS registers no name. */
function addSkyRow(
  walletClient: WalletClient,
  publicClient: PublicClient,
  forwardingTable: Address,
  sky: Pick<SkyBridge, "sUsds" | "portal">,
  fees: { depositSIPAFactory: Address; sweepTip: bigint },
): Promise<void> {
  return addForwardingTableRow(walletClient, publicClient, forwardingTable, {
    token: sky.sUsds,
    portal: sky.portal,
    factories: [
      {
        sipaFactory: fees.depositSIPAFactory,
        beneficiaryFee: SKY_DEPOSIT_BENEFICIARY_FEE(),
        sweepTip: fees.sweepTip,
      },
    ],
  })
}

function env(name: string, fallback = ""): string {
  return process.env[name] || fallback
}

function required(spec: RequiredSpec): string {
  const value = env(spec.env)
  if (!spec.pattern.test(value)) {
    throw new Error(
      `${spec.env} is required for ${spec.field} and must match ${
        spec.pattern
      } (got ${JSON.stringify(value)})`,
    )
  }
  return value
}

function requiredNonZero(spec: RequiredSpec): string {
  const value = required(spec)
  if (/^0x0+$/i.test(value)) {
    throw new Error(`${spec.env} (${spec.field}) must not be the zero address`)
  }
  return value
}

function requireHttpUrl(name: string, fallback = ""): string {
  const value = env(name, fallback)
  try {
    const url = new URL(value)
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error()
  } catch {
    throw new Error(`${name} must be an http(s) URL (got ${JSON.stringify(value)})`)
  }
  return value
}

function optionalAddress(name: string): string | undefined {
  const value = env(name)
  if (!value) return undefined
  if (!L1_ADDRESS.test(value)) {
    throw new Error(`${name} must be an L1 address (got ${JSON.stringify(value)})`)
  }
  return value
}

function allRequiredEnvPresent(): boolean {
  return REQUIRED.every((spec) => spec.pattern.test(env(spec.env)))
}

function sameAddress(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase()
}

function secp256k1PublicKeyPoint(privateKey: Hex): { x: bigint; y: bigint } {
  const publicKey = privateKeyToAccount(privateKey).publicKey // uncompressed SEC1: 0x04 || X(32) || Y(32)
  return {
    x: BigInt(`0x${publicKey.slice(4, 68)}`),
    y: BigInt(`0x${publicKey.slice(68, 132)}`),
  }
}

export async function resolverL2Address(): Promise<Hex> {
  const secret = env("OXIDE_RESOLVER_L2_ACCOUNT_SECRET", DEFAULT_RESOLVER_L2_ACCOUNT_SECRET)
  const salt = env("OXIDE_RESOLVER_L2_ACCOUNT_SALT", DEFAULT_RESOLVER_L2_ACCOUNT_SALT)
  if (!L2_ADDRESS.test(secret) || !L2_ADDRESS.test(salt)) {
    throw new Error(
      "OXIDE_RESOLVER_L2_ACCOUNT_SECRET and OXIDE_RESOLVER_L2_ACCOUNT_SALT must be 32-byte hex",
    )
  }
  const accountSecret = Fr.fromString(secret)
  return (
    await getSchnorrAccountContractAddress(
      deriveSchnorrSigningKey(accountSecret),
      Fr.fromString(salt),
      accountSecret,
    )
  ).toString() as Hex
}

/**
 * The resolver-service's SIPA broadcaster sends its L2 broadcasts from the Schnorr account derived
 * from OXIDE_RESOLVER_L2_ACCOUNT_{SECRET,SALT} and hard-fails while that account is undeployed.
 * Upstream that deploy belongs to oxide's resolver-cutover step, which sandbox parity has no
 * equivalent of, so deploy it here, paid via the canonical SponsoredFPC. Idempotent: PXE
 * `getContractMetadata` reads the init-nullifier (`node.getContract` misses Schnorr accounts).
 */
export async function ensureResolverL2AccountDeployed(aztecNodeUrl: string): Promise<void> {
  const secret = env("OXIDE_RESOLVER_L2_ACCOUNT_SECRET", DEFAULT_RESOLVER_L2_ACCOUNT_SECRET)
  const salt = env("OXIDE_RESOLVER_L2_ACCOUNT_SALT", DEFAULT_RESOLVER_L2_ACCOUNT_SALT)
  const accountSecret = Fr.fromString(secret)
  const expected = await resolverL2Address()
  const { wallet, paymentMethod } = await createAztecDeploymentWallet(aztecNodeUrl)
  // The signing key has to be oxide's domain-separated derivation, matching resolver-service's
  // broadcaster. The wallet's own default derivation yields a different address, and the account
  // deployed under it is one the broadcaster never signs from.
  const manager = await wallet.createSchnorrAccount(
    accountSecret,
    Fr.fromString(salt),
    deriveSchnorrSigningKey(accountSecret),
  )
  const address = (await manager.getCompleteAddress()).address
  if (address.toString().toLowerCase() !== expected.toLowerCase()) {
    throw new Error(
      `resolver L2 account mismatch: derived ${address.toString()}, resolver record has ${expected}`,
    )
  }
  const metadata = await wallet.getContractMetadata(address)
  if (metadata.initializationStatus === ContractInitializationStatus.INITIALIZED) {
    console.log(`Resolver L2 account already deployed at ${expected}`)
    return
  }
  console.log(`Deploying resolver L2 account at ${expected}...`)
  const deployMethod = await manager.getDeployMethod()
  try {
    await deployMethod.send({
      from: NO_FROM,
      universalDeploy: true,
      contractAddressSalt: Fr.fromString(salt),
      fee: { paymentMethod },
    })
    console.log("Resolver L2 account deployed.")
  } catch (error) {
    // The resolver account is deterministic (fixed secret+salt). On a shared node it can already be
    // deployed while the `node.getContract` probe above hasn't observed it, so the redeploy spends an
    // already-spent deployment nullifier — which itself proves the account exists. Treat as deployed.
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes("Existing nullifier")) {
      console.log(`Resolver L2 account already deployed at ${expected} (existing nullifier).`)
      return
    }
    throw error
  }
}

/** The spec for one env var. By name, not index: this file is in no typecheck program, so an
 *  index literal left over from a dropped entry would read the wrong variable in silence. */
function spec(envName: string): RequiredSpec {
  const found = REQUIRED.find((entry) => entry.env === envName)
  if (!found) throw new Error(`no REQUIRED spec for ${envName}`)
  return found
}

function envOutputs(): OxideSandboxOutputs {
  const req = (envName: string) => required(spec(envName))
  return {
    bridgeKey: DAI_ROW,
    token: req("OXIDE_SANDBOX_TOKEN"),
    registry: req("OXIDE_SANDBOX_REGISTRY"),
    accountFactory: req("OXIDE_SANDBOX_ACCOUNT_FACTORY"),
    paymaster: req("OXIDE_SANDBOX_PAYMASTER"),
    depositSIPAFactory: req("OXIDE_SANDBOX_DEPOSIT_SIPA_FACTORY"),
    registrationSIPAFactory: req("OXIDE_SANDBOX_REGISTRATION_SIPA_FACTORY"),
    addPasskeySIPAFactory: req("OXIDE_SANDBOX_ADD_PASSKEY_SIPA_FACTORY"),
    resolverProofVerifier: req("OXIDE_SANDBOX_RESOLVER_PROOF_VERIFIER"),
    portal: req("OXIDE_SANDBOX_PORTAL"),
    forwardingTable: req("OXIDE_SANDBOX_FORWARDING_TABLE"),
    feeToken: req("OXIDE_SANDBOX_TOKEN"),
    depositSubsidy: req("OXIDE_SANDBOX_DEPOSIT_SUBSIDY"),
    withdrawalSubsidy: req("OXIDE_SANDBOX_WITHDRAWAL_SUBSIDY"),
    proverSubsidy: req("OXIDE_SANDBOX_PROVER_SUBSIDY"),
    plainWithdrawalExecutor: req("OXIDE_SANDBOX_PLAIN_WITHDRAWAL_EXECUTOR"),
    stablecoinWithdrawalExecutor: req("OXIDE_SANDBOX_STABLECOIN_WITHDRAWAL_EXECUTOR"),
    stablecoinWithdrawalSubsidy: req("OXIDE_SANDBOX_STABLECOIN_WITHDRAWAL_SUBSIDY"),
    l2Token: req("OXIDE_SANDBOX_L2_TOKEN"),
    l2Broadcaster: req("OXIDE_SANDBOX_L2_BROADCASTER"),
    operationExecutor: req("OXIDE_SANDBOX_OPERATION_EXECUTOR"),
    registrationController: requiredNonZero(spec("OXIDE_SANDBOX_REGISTRATION_CONTROLLER")),
    sipaResolver: requiredNonZero(spec("OXIDE_SANDBOX_SIPA_RESOLVER")),
    accountMetadataRegistry: requiredNonZero(spec("OXIDE_SANDBOX_ACCOUNT_METADATA_REGISTRY")),
    swapEscrowFactoryV2: optionalAddress("OXIDE_SANDBOX_SWAP_ESCROW_FACTORY_V2"),
    zkTranscriptLib: optionalAddress("OXIDE_SANDBOX_ZK_TRANSCRIPT_LIB"),
    certManager: optionalAddress("OXIDE_SANDBOX_CERT_MANAGER"),
    namePortal: optionalAddress("OXIDE_SANDBOX_NAME_PORTAL"),
    nitroValidator: requiredNonZero(spec("OXIDE_SANDBOX_NITRO_VALIDATOR")),
    frozenNotesRefundVerifier: optionalAddress("OXIDE_SANDBOX_FROZEN_NOTES_REFUND_VERIFIER"),
    frozenDepositsRefundVerifier: optionalAddress("OXIDE_SANDBOX_FROZEN_DEPOSIT_REFUND_VERIFIER"),
    unprocessedDepositRefundVerifier: optionalAddress(
      "OXIDE_SANDBOX_UNPROCESSED_DEPOSIT_REFUND_VERIFIER",
    ),
    rollupVersion: env("OXIDE_SANDBOX_ROLLUP_VERSION", "1"),
  }
}

async function deployMockNitroValidator(client: ExtendedViemWalletClient): Promise<EthAddress> {
  const { address } = await deployL1Contract(
    client,
    MockNitroValidatorAbi,
    MockNitroValidatorBytecode,
    [],
  )
  return address
}

/**
 * The cert manager of a MockNitroValidator, set to a fresh MockCertManager when it has none. The
 * mock validator never calls it, but a TeeRegistry requires one that matches its validator's.
 */
async function mockCertManagerOf(
  client: ExtendedViemWalletClient,
  nitroValidator: EthAddress,
): Promise<EthAddress> {
  const validator = getContract({
    address: nitroValidator.toString() as Address,
    abi: MockNitroValidatorAbi,
    client,
  })
  const current = EthAddress.fromString(await validator.read.certManager())
  if (!current.isZero()) return current
  const { address } = await deployL1Contract(
    client,
    MockCertManagerAbi,
    MockCertManagerBytecode,
    [],
  )
  await client.waitForTransactionReceipt({
    hash: await validator.write.setCertManager([address.toString() as Address]),
  })
  return address
}

/**
 * Publishes the L2 OxideToken for the portal `factory` predicts for `args`, then deploys that portal
 * bound to it. The token's name, symbol and decimals are the underlying's, since a wallet registers
 * the token from what `readOxideTokenImmutables` reads off the portal; the deploy checks they agree.
 */
export async function deployPortalWithToken(params: {
  client: ExtendedViemWalletClient
  factory: PortalFactoryContract
  teeRegistry: EthAddress
  args: PortalArgs
  wallet: any
  from: AztecAddress
}): Promise<{ portal: OxidePortalContract; l2Token: AztecAddress }> {
  const underlying = {
    address: params.args.underlying.toString() as Address,
    abi: erc20Abi,
  } as const
  const [name, symbol, decimals] = await Promise.all([
    params.client.readContract({ ...underlying, functionName: "name" }),
    params.client.readContract({ ...underlying, functionName: "symbol" }),
    params.client.readContract({ ...underlying, functionName: "decimals" }),
  ])
  const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.oxideToken)
  const l2Token = await publishAndLockOxideTokenWithArtifact(
    params.wallet,
    artifact,
    {
      portal: await params.factory.predictPortalAddress(params.args),
      teeRegistry: params.teeRegistry,
      name,
      symbol,
      decimals,
      maxNoteAmount: params.args.txAmountCap,
    },
    params.from,
  )
  const { portal } = await params.factory.deployPortal(params.args, l2Token.address, {
    waitForReceipt: true,
  })
  const registered = await predictOxideTokenInstanceWithArtifact(
    artifact,
    await readOxideTokenImmutables(portal),
  )
  if (!registered.address.equals(l2Token.address)) {
    throw new Error(
      `portal ${portal.address} reads back token immutables for ${registered.address}, not the ` +
        `published token ${l2Token.address}`,
    )
  }
  return { portal, l2Token: l2Token.address }
}

// Chainlink-shaped ETH/USD feed stub: 8 decimals, $3,000 fixed answer. The subsidies price via
// PRICE_FEED.decimals() + latestRoundData(), so these set deterministic sandbox subsidy economics.
async function deployMockPriceFeed(client: ExtendedViemWalletClient): Promise<EthAddress> {
  const { address } = await deployL1Contract(
    client,
    MockV3AggregatorAbi,
    MockV3AggregatorBytecode,
    [8, 3000_00000000n],
  )
  return address
}

/** DAI the sandbox deposit subsidy holds to pay the relayer's gas on sweeps that credit its minimum. */
const SANDBOX_SUBSIDY_FUNDING = 10_000n * 10n ** 18n
/** The least a subsidised sweep must credit on L2: 0.1 DAI, under what a backup passkey's funding leaves. */
const SANDBOX_SUBSIDY_MIN_CREDITED = 10n ** 17n
/** The cap is priced at this gas price or the live one, whichever is higher, so it stays at or above the
 *  subsidy's own quote while anvil's base fee drifts. */
const SANDBOX_SUBSIDY_GAS_PRICE_FLOOR = 10n ** 10n

/**
 * Makes the subsidy read as live to the wallet: a relayer profit, a cap at or above its own quote for an add-passkey
 * sweep with a clone deploy by a relayer new to the token, a credit minimum, and a token balance.
 */
async function configureSandboxDepositSubsidy(
  client: ExtendedViemWalletClient,
  publicClient: ReturnType<typeof createPublicClient>,
  args: {
    depositSubsidy: EthAddress
    token: Address
    priceFeed: EthAddress
    addPasskeySIPAFactory: Address
  },
): Promise<void> {
  const subsidy = {
    address: args.depositSubsidy.toString() as Address,
    abi: DepositSubsidyAbi,
  } as const
  const feed = { address: args.priceFeed.toString() as Address, abi: MockV3AggregatorAbi } as const
  const [[, sweepGas], deployGas, freshGas, round, feedDecimals, tokenDecimals, gasPrice] =
    await Promise.all([
      publicClient.readContract({
        ...subsidy,
        functionName: "$sweepGasCeilings",
        args: [args.addPasskeySIPAFactory],
      }),
      publicClient.readContract({ ...subsidy, functionName: "SWEEP_GAS_DEPLOY_ALLOWANCE" }),
      publicClient.readContract({ ...subsidy, functionName: "FRESH_BALANCE_GAS" }),
      publicClient.readContract({ ...feed, functionName: "latestRoundData" }),
      publicClient.readContract({ ...feed, functionName: "decimals" }),
      publicClient.readContract({
        address: args.token,
        abi: MintableTokenAbi,
        functionName: "decimals",
      }),
      publicClient.getGasPrice(),
    ])
  const usdPerEth = round[1]
  const pricedGasPrice =
    gasPrice > SANDBOX_SUBSIDY_GAS_PRICE_FLOOR ? gasPrice : SANDBOX_SUBSIDY_GAS_PRICE_FLOOR
  // DepositSubsidy.quoteSubsidy's arithmetic: gas times gas price, in token units at the feed's rate.
  const tokenWeiPerEth = (usdPerEth * 10n ** BigInt(tokenDecimals)) / 10n ** BigInt(feedDecimals)
  const max = ((sweepGas + deployGas + freshGas) * pricedGasPrice * tokenWeiPerEth) / 10n ** 18n
  const waitFor = async (hash: Hex) => {
    const receipt = await publicClient.waitForTransactionReceipt({ hash })
    if (receipt.status !== "success") throw new Error(`deposit subsidy setup tx ${hash} reverted`)
  }
  await waitFor(
    await client.writeContract({
      ...subsidy,
      functionName: "setDepositConfig",
      args: [ADD_PASSKEY_SWEEP_FEE, max, SANDBOX_SUBSIDY_MIN_CREDITED],
    }),
  )
  await waitFor(
    await client.writeContract({
      address: args.token,
      abi: MintableTokenAbi,
      functionName: "mint",
      args: [subsidy.address, SANDBOX_SUBSIDY_FUNDING],
    }),
  )
}

/** The most the stablecoin withdrawal subsidy pays for one release: the v6-prod DAI bridge's cap. */
const SANDBOX_STABLECOIN_WITHDRAWAL_MAX_SUBSIDY = 135n * 10n ** 17n

/**
 * Prices the stablecoin withdrawal subsidy from a zero start price and funds it. It pays nothing at or below its start
 * price, so the seed's price would leave a release on anvil's low base fee unpaid.
 */
async function configureSandboxStablecoinWithdrawalSubsidy(
  client: ExtendedViemWalletClient,
  publicClient: ReturnType<typeof createPublicClient>,
  args: { subsidy: EthAddress; token: Address },
): Promise<void> {
  const subsidy = args.subsidy.toString() as Address
  const waitFor = async (hash: Hex) => {
    const receipt = await publicClient.waitForTransactionReceipt({ hash })
    if (receipt.status !== "success") {
      throw new Error(`stablecoin withdrawal subsidy setup tx ${hash} reverted`)
    }
  }
  await waitFor(
    await client.writeContract({
      address: subsidy,
      abi: StablecoinWithdrawalSubsidyAbi,
      functionName: "setPricing",
      args: [{ startPriceWei: 0n, maxSubsidy: SANDBOX_STABLECOIN_WITHDRAWAL_MAX_SUBSIDY }],
    }),
  )
  await waitFor(
    await client.writeContract({
      address: args.token,
      abi: MintableTokenAbi,
      functionName: "mint",
      args: [subsidy, SANDBOX_SUBSIDY_FUNDING],
    }),
  )
}

const MAINNET_ETH_USD_FEED = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419" as Address

/**
 * Etch the Mock Chainlink ETH/USD feed at the mainnet address - it's used by swap on withdraw.
 */
async function etchRelayerPriceFeed(
  publicClient: ReturnType<typeof createPublicClient>,
  deployedFeed: EthAddress,
): Promise<void> {
  const runtime = await publicClient.getCode({ address: deployedFeed.toString() as Address })
  if (!runtime) throw new Error(`price feed ${deployedFeed} has no runtime code`)
  await publicClient.request({
    method: "anvil_setCode" as never,
    params: [MAINNET_ETH_USD_FEED, runtime] as never,
  })
  const word = (v: bigint) => `0x${v.toString(16).padStart(64, "0")}`
  // Slot 0 feedDecimals, slot 1 answer, slot 2 updatedAtOverride: 0 = always fresh. A forked L1
  // holds the proxy's own word in slot 2.
  for (const [slot, value] of [
    [0n, 8n],
    [1n, 1_00000000n],
    [2n, 0n],
  ] as const) {
    await publicClient.request({
      method: "anvil_setStorageAt" as never,
      params: [MAINNET_ETH_USD_FEED, word(slot), word(value)] as never,
    })
  }
}

// USDC and USDT have mainnet's 6 decimals: the escrow's stable min-out assumes them, so 18-dp mocks
// would let any rate through.
const STABLE_DECIMALS = 6
const ONE_STABLE = 10n ** BigInt(STABLE_DECIMALS)
// The mocks price output per 1e18 input units. Per DAI in: 0.99 stablecoins (off parity so a rate
// mixup shows in amounts) and 1/3000 ETH (the price-feed stub's $3,000).
const SWAP_STABLE_RATE = (99n * ONE_STABLE) / 100n
/** The escrow's ETH/USD feed answer, 8-decimal Chainlink scale — the $3,000 SWAP_ETH_RATE assumes. */
const SWAP_ETH_USD_PRICE = 3000_00000000n
const SWAP_ETH_RATE = 10n ** 18n / 3000n
// The ETH route's router hop sells USDC, so its rate is per USDC rather than per DAI.
const SWAP_ROUTER_WETH_RATE = (SWAP_ETH_RATE * ONE_TOKEN) / ONE_STABLE
const SWAP_ROUTER_TOKEN_LIQUIDITY = 1_000_000n * ONE_STABLE
// Sized off the deployment's own ceiling: 100 ETH covered only 300k DAI of cumulative ETH-route
// volume, below CAPS_GLOBAL_LIMIT, so the router ran dry before the portal ever refused a deposit.
const SWAP_ROUTER_ETH_LIQUIDITY = (CAPS_GLOBAL_LIMIT * SWAP_ETH_RATE) / ONE_TOKEN
// The DAI/WETH pair the escrow's gas swap sells into, priced at the feed's $3,000.
const SWAP_PAIR_WETH_RESERVE = 100n * ONE_TOKEN
const SWAP_PAIR_DAI_RESERVE = 3000n * SWAP_PAIR_WETH_RESERVE

/**
 * Swap-on-withdraw stack: mock output tokens + a pre-funded MockUniversalRouter stand in for
 * Uniswap, so every escrow route executes on sandbox — USDC/USDT pay 6-dp mock ERC20s, the ETH
 * route pays raw anvil ETH through the router's UNWRAP_WETH branch. The gas swap sells DAI into a
 * pre-funded MockUniswapV2Pair that pays MockWETH9, which the escrow unwraps. The factory's CREATE2
 * escrows commit to these exact addresses.
 */
async function deploySwapOnWithdrawStack(
  client: ExtendedViemWalletClient,
  publicClient: ReturnType<typeof createPublicClient>,
  dai: Address,
): Promise<string> {
  const deployToken = async (name: string, symbol: string): Promise<Address> => {
    const { address } = await deployL1Contract(client, MintableTokenAbi, MintableTokenBytecode, [
      name,
      symbol,
      STABLE_DECIMALS,
    ])
    return address.toString() as Address
  }
  const usdc = await deployToken("Mock USDC", "mUSDC")
  const usdt = await deployToken("Mock USDT", "mUSDT")
  const { address: wethAddress } = await deployL1Contract(
    client,
    MockWETH9Abi,
    MockWETH9Bytecode,
    [],
  )
  const weth = wethAddress.toString() as Address
  const { address: pairAddress } = await deployL1Contract(
    client,
    MockUniswapV2PairAbi,
    MockUniswapV2PairBytecode,
    [dai, weth],
  )
  const daiWethPair = pairAddress.toString() as Address
  const { address: routerAddress } = await deployL1Contract(
    client,
    MockUniversalRouterAbi,
    MockUniversalRouterBytecode,
    [],
  )
  const router = routerAddress.toString() as Address
  // The stable routes settle through Curve rather than the router, and the escrow prices its ETH
  // route off a feed, so both are part of the address the escrow commits to.
  const { address: threePoolAddress } = await deployL1Contract(
    client,
    MockCurve3PoolAbi,
    MockCurve3PoolBytecode,
    [],
  )
  const threePool = threePoolAddress.toString() as Address
  const { address: ethUsdFeedAddress } = await deployL1Contract(
    client,
    MockV3AggregatorAbi,
    MockV3AggregatorBytecode,
    [8, SWAP_ETH_USD_PRICE],
  )
  const ethUsdFeed = ethUsdFeedAddress.toString() as Address

  const waitFor = async (hash: Hex) => {
    const receipt = await publicClient.waitForTransactionReceipt({ hash })
    if (receipt.status !== "success") throw new Error(`swap stack setup tx ${hash} reverted`)
  }
  for (const token of [usdc, usdt]) {
    for (const holder of [router, threePool]) {
      await waitFor(
        await client.writeContract({
          address: token,
          abi: MintableTokenAbi,
          functionName: "mint",
          args: [holder, SWAP_ROUTER_TOKEN_LIQUIDITY],
        }),
      )
    }
  }
  await waitFor(
    await client.writeContract({
      address: threePool,
      abi: MockCurve3PoolAbi,
      functionName: "setCoins",
      args: [dai, usdc, usdt],
    }),
  )
  for (const tokenOut of [usdc, usdt]) {
    await waitFor(
      await client.writeContract({
        address: threePool,
        abi: MockCurve3PoolAbi,
        functionName: "setRate",
        args: [tokenOut, SWAP_STABLE_RATE],
      }),
    )
  }
  for (const [tokenOut, rate] of [
    [usdc, SWAP_STABLE_RATE],
    [usdt, SWAP_STABLE_RATE],
    [weth, SWAP_ROUTER_WETH_RATE],
  ] as const) {
    await waitFor(
      await client.writeContract({
        address: router,
        abi: MockUniversalRouterAbi,
        functionName: "setRate",
        args: [tokenOut, rate],
      }),
    )
  }
  await waitFor(await client.sendTransaction({ to: router, value: SWAP_ROUTER_ETH_LIQUIDITY }))
  await waitFor(
    await client.writeContract({
      address: dai,
      abi: MintableTokenAbi,
      functionName: "mint",
      args: [daiWethPair, SWAP_PAIR_DAI_RESERVE],
    }),
  )
  await waitFor(
    await client.writeContract({
      address: weth,
      abi: MockWETH9Abi,
      functionName: "deposit",
      value: SWAP_PAIR_WETH_RESERVE,
    }),
  )
  await waitFor(
    await client.writeContract({
      address: weth,
      abi: MockWETH9Abi,
      functionName: "transfer",
      args: [daiWethPair, SWAP_PAIR_WETH_RESERVE],
    }),
  )
  await waitFor(
    await client.writeContract({
      address: daiWethPair,
      abi: MockUniswapV2PairAbi,
      functionName: "sync",
    }),
  )

  // The vendored viem's PublicClient is structurally incompatible with the workspace one.
  return await deploySwapEscrowFactory(
    client,
    publicClient as Parameters<typeof deploySwapEscrowFactory>[1],
    { dai, usdc, usdt, weth, router, threePool, ethUsdFeed, daiWethPair },
  )
}

export async function ensureSandboxResolver(params: {
  l1RpcUrl: string
  accountMetadataRegistry: Address
  forwardingTable: Address
  resolverGatewayUrl: string
  /**
   * The registry is shared across bands (adopted). The existing resolver record is the earlier
   * band's, with a per-generation table + gateway URL. Post-cutover the shared resolver should point
   * at the current table, so re-point it in place instead of failing on the mismatch.
   */
  adoptingShared?: boolean
}): Promise<Address> {
  const relayerKey = env("L1_PRIVATE_KEY", DEFAULT_RELAYER_KEY) as Hex
  const publicClient = anvilPublicClient(params.l1RpcUrl, { ccipRead: false })
  const account = privateKeyToAccount(relayerKey)
  const walletClient = createWalletClient({
    account,
    chain: foundry,
    transport: http(params.l1RpcUrl),
  })
  const l2Address = await resolverL2Address()
  const resolverPrivateKey = env("OXIDE_RESOLVER_PRIVATE_KEY", DEFAULT_RESOLVER_PRIVATE_KEY) as Hex
  const desired = {
    publicKey: secp256k1PublicKeyPoint(resolverPrivateKey),
    l2Address,
    url: params.resolverGatewayUrl,
    oxidePortal: params.forwardingTable,
  }
  // The record is keyed by msg.sender and written as a whole struct, so there is no enumeration to
  // check membership against: an unwritten record reads back with an empty url.
  const existing = await readResolverOperator(
    publicClient as any,
    params.accountMetadataRegistry,
    account.address,
  )
  if (existing.url.length > 0) {
    const matches =
      existing.url === desired.url &&
      sameAddress(existing.oxidePortal, desired.oxidePortal) &&
      existing.l2Address.toLowerCase() === l2Address.toLowerCase()
    if (matches) {
      console.log(`Sandbox resolver-operator record already registered for ${account.address}.`)
      return account.address
    }
    const staticFieldsMatch =
      existing.url === desired.url && sameAddress(existing.oxidePortal, desired.oxidePortal)
    if (!staticFieldsMatch && !params.adoptingShared) {
      throw new Error(
        `Sandbox resolver-operator record for ${account.address} already exists but does not match the manifest ` +
          `(url=${existing.url}, forwardingTable=${existing.oxidePortal}). ` +
          "Restart the sandbox or use a fresh L1_PRIVATE_KEY before regenerating sandbox.json.",
      )
    }
    // Shared registry (adopt path): re-point the operator at this band's table + gateway URL. The
    // table is the SIPA-derivation input and the URL the gateway the resolver serves.
    console.log(`Re-pointing shared resolver-operator record for ${account.address}...`)
  } else {
    console.log(`Registering sandbox resolver-operator record for ${account.address}...`)
  }
  await setResolverOperator(
    walletClient as any,
    publicClient as any,
    params.accountMetadataRegistry,
    desired,
  )
  return account.address
}

/**
 * Node-publish the canonical SponsoredFPC so services that resolve it via `node.getContract` find
 * it — the resolver-service's broadcaster builds an ephemeral PXE and fetches the FPC instance from
 * the node, exactly as it does for the Broadcaster/l2Token this script already publishes.
 * `aztec start --local-network` does not publish it (the stock sandbox does), and a PXE-only
 * registration isn't node-visible. Idempotent: skips when the instance already has node code.
 */
export async function ensureSponsoredFpcPublished(params: {
  node: ReturnType<typeof createAztecNodeClient>
  wallet: any
  from: any
  paymentMethod: Awaited<ReturnType<typeof getSponsoredFeePaymentMethod>>
}): Promise<void> {
  const instance = await getSponsoredFPCInstance()
  if (await params.node.getContract(instance.address)) {
    console.log(`SponsoredFPC already published at ${instance.address.toString()}`)
    return
  }
  console.log(`Publishing canonical SponsoredFPC at ${instance.address.toString()}...`)
  // Salt + universal (deployer-zero) are instantiation options passed at deploy() construction — not
  // send() — taken from the canonical instance so the published address matches what every consumer
  // computes via getSponsoredFPCInstance. (Passing them to send() leaves the deployer as the sender
  // and the salt random, yielding a different address.)
  const { contract } = await SponsoredFPCContract.deploy(params.wallet, {
    salt: instance.salt,
    universalDeploy: true,
  }).send({
    from: params.from.getAddress(),
    fee: { paymentMethod: params.paymentMethod },
  })
  if (!contract.address.equals(instance.address)) {
    throw new Error(
      `Deployed SponsoredFPC at ${contract.address.toString()} does not match the canonical address ` +
        `${instance.address.toString()} — salt/deployer mismatch`,
    )
  }
}

/**
 * Deploy the band-invariant L1 contracts (the alternative to adopting them from a source manifest).
 * Builds its own clients from the same relayer key the caller uses, so the deployer/owner match
 * and the viem client types are the proven inferred ones.
 */
async function deploySharedContracts(c: {
  l1RpcUrl: string
  relayerKey: Hex
  paymasterSignerKey: Hex
  bundlerKey: Hex
  domainOwnerKey: Hex
  /** The Aztec L1 Registry, which the NamePortal resolves a rollup version's Inbox through. */
  aztecRegistry: Address
  /** A DAI already on the L1, taken in place of deploying the sandbox's. */
  feeToken?: Address
}): Promise<SharedAddresses> {
  console.log("Deploying L1 account/registry stack (shared)...")
  const publicClient = anvilPublicClient(c.l1RpcUrl)
  const deployer = privateKeyToAccount(c.relayerKey)
  const walletClient = createWalletClient({
    account: deployer,
    chain: foundry,
    transport: http(c.l1RpcUrl),
  })
  const extendedClient = createExtendedL1Client([c.l1RpcUrl], c.relayerKey, foundry)
  const owner = EthAddress.fromString(deployer.address)

  const entryPoint = await deployCanonicalEntryPoint(walletClient, publicClient)
  const accountFactory = await deployOxideAccountFactory(walletClient, publicClient)
  const paymaster = await deployOxidePaymaster(
    walletClient,
    publicClient,
    entryPoint,
    privateKeyToAccount(c.paymasterSignerKey).address,
    privateKeyToAccount(c.bundlerKey).address,
  )
  await fundPaymaster(walletClient, publicClient, paymaster, parseEther("1"))
  const { verifier, zkTranscriptLib } = await deployResolverVerifierAndZkTranscriptLib(
    walletClient,
    publicClient,
  )
  // Deploy the fee token before the registry: the RegistrationController constructor binds
  // FEE_TOKEN as an immutable (registration deposits must arrive in it), so it must exist first.
  // The sandbox's DAI is an 18-dp MintableToken, which the L2 OxideToken mirrors.
  const deployDai = async (): Promise<Address> => {
    const hash = await walletClient.deployContract({
      account: deployer,
      chain: foundry,
      abi: MintableTokenAbi,
      bytecode: MintableTokenBytecode,
      args: ["DAI", "DAI", 18],
    })
    const { contractAddress } = await publicClient.waitForTransactionReceipt({ hash })
    if (!contractAddress) throw new Error("DAI deployment returned no contract address")
    return contractAddress
  }
  const token = c.feeToken ?? (await deployDai())
  // The SIPA factories pin the generation's forwarding table, so they and the resolver on the deposit factory
  // deploy with it, not here.
  checkRegistrationPricing()
  const registry = await deployNameRegistry(
    walletClient,
    publicClient,
    deployer.address,
    privateKeyToAccount(c.domainOwnerKey).address,
  )
  const accountMetadataRegistry = await deployAccountMetadataRegistry(
    walletClient,
    publicClient,
    registry,
  )
  await updateAccountMetadataRegistry(
    walletClient as any,
    publicClient as any,
    registry,
    accountMetadataRegistry,
  )
  const { namePortal, registrationController } = await deployNameRelay({
    ...c,
    registry,
    accountFactory,
    token,
  })
  const nitroValidator = await deployMockNitroValidator(extendedClient)
  return {
    token,
    registry,
    accountMetadataRegistry,
    accountFactory,
    paymaster,
    resolverProofVerifier: verifier,
    zkTranscriptLib,
    nitroValidator: nitroValidator.toString(),
    registrationController,
    namePortal,
  }
}

/**
 * The NamePortal relays a claimed name to the L2 address a registration names, on a rollup of
 * `aztecRegistry`. The RegistrationController holds the payment policy. The registry points at it
 * once it allows a registration factory (bindNameCore).
 */
async function deployNameRelay(c: {
  l1RpcUrl: string
  relayerKey: Hex
  aztecRegistry: Address
  registry: Address
  accountFactory: Address
  token: Address
}): Promise<{ namePortal: Address; registrationController: Address }> {
  const publicClient = anvilPublicClient(c.l1RpcUrl)
  const walletClient = createWalletClient({
    account: privateKeyToAccount(c.relayerKey),
    chain: foundry,
    transport: http(c.l1RpcUrl),
  })
  const namePortal = await deployNamePortal(
    walletClient,
    publicClient,
    c.registry,
    c.aztecRegistry,
    c.accountFactory,
  )
  const registrationController = await deployRegistrationController(
    walletClient,
    publicClient,
    c.registry,
    c.token,
    registrationScheduleMin(),
    registrationScheduleFee(),
  )
  return { namePortal, registrationController }
}

/**
 * Binds a generation's SIPA factories to the name contracts, in l1-deployer's name-core order: the
 * controller allows the registration factory, then the registry points at the controller and at a
 * new resolver on the deposit factory. The table must list the factories' rows first. Returns the
 * resolver.
 */
async function bindNameCore(
  walletClient: WalletClient,
  publicClient: PublicClient,
  c: {
    registry: Address
    registrationController: Address
    verifier: Address
    factories: SIPAFactories
  },
): Promise<Address> {
  await setRegistrationFactory(
    walletClient,
    publicClient,
    c.registrationController,
    c.factories.registrationSIPAFactory,
    true, // allowed
  )
  await updateRegistrationController(
    walletClient as any,
    publicClient as any,
    c.registry,
    c.registrationController,
  )
  const sipaResolver = await deploySIPAResolver(
    walletClient,
    publicClient,
    c.registry,
    c.factories.depositSIPAFactory,
    c.verifier,
  )
  await updateResolver(walletClient as any, publicClient as any, c.registry, sipaResolver)
  return sipaResolver
}

/**
 * Deploys a new resolver verifier, NamePortal and controller on adopted accounts. The registry keeps
 * existing names.
 */
async function deployNameCore(c: {
  l1RpcUrl: string
  relayerKey: Hex
  aztecRegistry: Address
  registry: Address
  accountFactory: Address
  token: Address
}): Promise<
  Pick<
    SharedAddresses,
    "resolverProofVerifier" | "zkTranscriptLib" | "namePortal" | "registrationController"
  >
> {
  const publicClient = anvilPublicClient(c.l1RpcUrl)
  const deployer = privateKeyToAccount(c.relayerKey)
  const walletClient = createWalletClient({
    account: deployer,
    chain: foundry,
    transport: http(c.l1RpcUrl),
  })
  const { verifier, zkTranscriptLib } = await deployResolverVerifierAndZkTranscriptLib(
    walletClient,
    publicClient,
  )
  const relay = await deployNameRelay(c)
  return { resolverProofVerifier: verifier, zkTranscriptLib, ...relay }
}

/** The Aztec node's info, once its L1 contracts are on the L1 that `l1RpcUrl` serves. */
async function nodeOnL1(l1RpcUrl: string, aztecNodeUrl: string) {
  const publicClient = anvilPublicClient(l1RpcUrl)
  const [chainId, nodeInfo] = await Promise.all([
    publicClient.getChainId(),
    createAztecNodeClient(aztecNodeUrl).getNodeInfo(),
  ])
  if (chainId !== 31337) {
    throw new Error(`Expected local L1 chainId 31337 at ${l1RpcUrl}, got ${chainId}`)
  }
  const l1 = nodeInfo.l1ContractAddresses

  // The Aztec node's own L1-contract addresses must actually have code on the L1 RPC this script
  // targets, or the node is watching a DIFFERENT L1 (e.g. `aztec start --local-network` run
  // without `--l1-rpc-urls`, which spins up its own disconnected embedded Anvil). Deterministic
  // Anvil genesis state means every read/write can still appear to succeed on the wrong chain —
  // the only symptom is that L1->L2 messages never become consumable. Fail fast here instead.
  const l1ContractChecks = [
    ["inboxAddress", l1.inboxAddress] as const,
    ["outboxAddress", l1.outboxAddress] as const,
    ["rollupAddress", l1.rollupAddress] as const,
    ["registryAddress", l1.registryAddress] as const,
  ]
  const missingContracts = (
    await Promise.all(
      l1ContractChecks.map(async ([name, address]) => {
        const code = await publicClient.getCode({ address: address.toString() as Address })
        return code && code !== "0x" ? null : name
      }),
    )
  ).filter((name) => name !== null)
  if (missingContracts.length > 0) {
    throw new Error(
      `Aztec node at ${aztecNodeUrl} reports L1 contracts (${missingContracts.join(
        ", ",
      )}) with no code ` +
        `at ${l1RpcUrl} — the node is watching a different L1. Start Aztec with ` +
        `'aztec start --local-network --l1-rpc-urls ${l1RpcUrl}' pointed at the same Anvil this script targets.`,
    )
  }
  return nodeInfo
}

/** Where the roots' runners take their output: each refuses a directory its repository does not ignore. */
const OXIDE_DIR = resolve(REPO_ROOT, "vendor/oxide")
const L1_DEPLOYER_DIR = resolve(REPO_ROOT, "packages/tooling/l1-deployer")
const LOCAL_BRIDGES_DIR = resolve(OXIDE_DIR, "dist/sandbox-bridges")
const LOCAL_ROOT_DIR = resolve(L1_DEPLOYER_DIR, "out/sandbox-root")
/** The OxideToken `pnpm build-contracts` compiled, which run_local_bridges --prebuilt publishes as the bridge's L2 token. */
const BUILT_OXIDE_TOKEN = resolve(
  REPO_ROOT,
  "packages/contracts/src/artifacts/target/oxide_token_contract/oxide_token_contract-OxideToken.json",
)
/** The env knobs of the old path's own stack: the roots set these figures themselves. */
const OLD_PATH_KNOBS = [
  "OXIDE_SANDBOX_DEPOSIT_FEE",
  "OXIDE_SANDBOX_REGISTRATION_SWEEP_FEE",
  "OXIDE_SANDBOX_WITHDRAWAL_FEE",
  "OXIDE_SANDBOX_FEE_BENEFICIARY",
]

type LocalBridgesFile = {
  certManager: string
  nitroValidator: string
  bridgeFactory: Record<
    | "portalFactory"
    | "teeRegistry"
    | "frozenNotesVerifier"
    | "frozenDepositsVerifier"
    | "unprocessedDepositVerifier",
    string
  >
}

type LocalRootFile = {
  priceFeed: string
  bridges: Record<string, Record<string, string>>
  channel: { operationExecutor: string }
  accounts: Record<"accountFactory" | "accountMetadataRegistry" | "nameRegistry", string>
  forwardingTable: { forwardingTable: string }
  nameCore: Record<string, string>
}

/** Runs one of the roots' CLIs and reads the JSON file it names on its last line of output. */
function runRootCli(
  what: string,
  cwd: string,
  args: string[],
  env: Record<string, string>,
  key: string,
): Record<string, unknown> {
  console.log(`Running ${what}...`)
  const output = execFileSync("node", args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "inherit"],
    encoding: "utf8",
    maxBuffer: 1 << 28,
  })
  process.stdout.write(output)
  const last = output
    .trim()
    .split("\n")
    .findLast((line) => line.startsWith("{"))
  const file = last && (JSON.parse(last) as Record<string, string>)[key]
  if (!file) throw new Error(`${what} named no ${key}`)
  return JSON.parse(readFileSync(file, "utf8"))
}

/**
 * Deploys the sandbox on the roots a deployed network runs: Oxide's run_local_bridges deploys the DAI bridge, and
 * zk.money's run_local_root the app on it, with the sandbox's registration terms and domain owner. The sandbox adds
 * what neither root deploys: the ERC-4337 EntryPoint and paymaster, a funded DepositSubsidy for each Portal, the
 * swap-on-withdraw stack, the L2 Broadcaster and the SponsoredFPC, and Sky savings and WETH, whose Portals come from
 * the bridges' PortalFactory and whose rows join the root's table. It prices and funds the root's stablecoin withdrawal
 * subsidy, which the root leaves at a zero cap. It deploys no vault: a vault's moves run through the whole multistep
 * feature, which oxide#1678 moved into zk.money's root, and run_local_root deploys no feature yet. With WETH it deploys
 * that feature's executor and WethAdapter alone, which a withdrawal as ETH runs through.
 */
export async function deploySandboxOnRoots(params: {
  l1RpcUrl: string
  aztecNodeUrl: string
  /** The enclave image the bridges' TeeRegistry admits. */
  pcr0: Buffer
  /** Deploy Sky savings as the deployment's second bridge. */
  sky: boolean
  /** Deploy WETH as a bridge of the deployment, with the executor that pays its withdrawals out as ETH. */
  weth: boolean
}): Promise<OxideSandboxOutputs> {
  console.log("Deploying the local oxide sandbox on the roots.")
  const set = OLD_PATH_KNOBS.filter((name) => env(name))
  if (set.length > 0) {
    throw new Error(
      `${set.join(", ")} configure the old path's own stack; the roots take no such figure`,
    )
  }
  checkRegistrationPricing()
  const relayerKey = env("L1_PRIVATE_KEY", DEFAULT_RELAYER_KEY) as Hex
  const paymasterSignerKey = env(
    "OXIDE_ACCOUNT_PAYMASTER_SIGNER_PRIVATE_KEY",
    DEFAULT_PAYMASTER_SIGNER_KEY,
  ) as Hex
  const bundlerKey = env("OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY", DEFAULT_BUNDLER_KEY) as Hex
  const domainOwnerKey = env(
    "OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY",
    DEFAULT_DOMAIN_OWNER_KEY,
  ) as Hex
  const publicClient = anvilPublicClient(params.l1RpcUrl)
  const deployer = privateKeyToAccount(relayerKey)
  const walletClient = createWalletClient({
    account: deployer,
    chain: foundry,
    transport: http(params.l1RpcUrl),
  })
  const extendedClient = createExtendedL1Client([params.l1RpcUrl], relayerKey, foundry)
  const owner = EthAddress.fromString(deployer.address)
  const nodeInfo = await nodeOnL1(params.l1RpcUrl, params.aztecNodeUrl)
  const chain = { ETH_RPC_URL: params.l1RpcUrl, AZTEC_NODE_URL: params.aztecNodeUrl }

  const local = runRootCli(
    "Oxide's run_local_bridges",
    OXIDE_DIR,
    ["deployer/dist/cli.js", "run_local_bridges", "--prebuilt", LOCAL_BRIDGES_DIR, DAI_ROW],
    {
      ...chain,
      LOCAL_PCR0: params.pcr0.toString("hex"),
      L2_TOKEN_ARTIFACT: BUILT_OXIDE_TOKEN,
    },
    "localBridgesFile",
  ) as LocalBridgesFile
  const root = runRootCli(
    "zk.money's run_local_root",
    L1_DEPLOYER_DIR,
    [
      "dist/cli.js",
      "run_local_root",
      LOCAL_ROOT_DIR,
      resolve(LOCAL_BRIDGES_DIR, "local-bridges.json"),
      "--registration-fee",
      String(registrationScheduleFee()),
      "--registration-min",
      String(registrationScheduleMin()),
      "--domain-owner",
      privateKeyToAccount(domainOwnerKey).address,
    ],
    chain,
    "localRootFile",
  ) as LocalRootFile
  const dai = root.bridges[DAI_ROW]!
  const token = dai.underlying as Address
  const portal = EthAddress.fromString(dai.portal!)
  const priceFeed = EthAddress.fromString(root.priceFeed)
  const operationExecutor = EthAddress.fromString(root.channel.operationExecutor)
  const factories: SIPAFactories = {
    depositSIPAFactory: root.nameCore.depositSIPAFactory as Address,
    registrationSIPAFactory: root.nameCore.registrationSIPAFactory as Address,
    addPasskeySIPAFactory: root.nameCore.addPasskeySIPAFactory as Address,
  }
  const forwardingTable = root.forwardingTable.forwardingTable as Address

  console.log("Deploying the ERC-4337 EntryPoint and paymaster...")
  const entryPoint = await deployCanonicalEntryPoint(walletClient, publicClient)
  const paymaster = await deployOxidePaymaster(
    walletClient,
    publicClient,
    entryPoint,
    privateKeyToAccount(paymasterSignerKey).address,
    privateKeyToAccount(bundlerKey).address,
  )
  await fundPaymaster(walletClient, publicClient, paymaster, parseEther("1"))
  await etchRelayerPriceFeed(publicClient, priceFeed)
  await configureSandboxStablecoinWithdrawalSubsidy(extendedClient, publicClient, {
    subsidy: EthAddress.fromString(dai.stablecoinWithdrawalSubsidy!),
    token,
  })
  // One per row, as on the old path. Only DAI's is configured and funded: the wallet offers a backup passkey only
  // where its subsidy reads as live. The sandbox relayer runs --allow-unprofitable, so it sweeps whether or not a
  // subsidy pays.
  const depositSubsidyOf = (bridgePortal: EthAddress) =>
    deployDepositSubsidy(
      extendedClient,
      owner,
      bridgePortal,
      operationExecutor,
      priceFeed,
      defaultSweepGasCeilings(factories),
    )
  const depositSubsidy = await depositSubsidyOf(portal)
  await configureSandboxDepositSubsidy(extendedClient, publicClient, {
    depositSubsidy,
    token,
    priceFeed,
    addPasskeySIPAFactory: factories.addPasskeySIPAFactory,
  })
  const swapEscrowFactoryV2 = await deploySwapOnWithdrawStack(extendedClient, publicClient, token)

  const {
    node: deployNode,
    wallet,
    from,
    paymentMethod,
  } = await createAztecDeploymentWallet(params.aztecNodeUrl)
  try {
    await ensureSponsoredFpcPublished({ node: deployNode, wallet, from, paymentMethod })
    console.log("Deploying the L2 Broadcaster...")
    const { contract: l2Broadcaster } = await BroadcasterContract.deploy(
      wallet,
      await getBroadcasterArtifact(),
    ).send({
      from: from.getAddress(),
      fee: { paymentMethod },
    })

    // Sky's Portal and WETH's come from the bridges' factory and share its TeeRegistry.
    const portalFactory = new PortalFactoryContract(
      extendedClient,
      local.bridgeFactory.portalFactory as Hex,
    )
    const deployPortal = async (underlying: string, txAmountCap = SANDBOX_TX_AMOUNT_CAP) => {
      const deployed = await deployPortalWithToken({
        client: extendedClient,
        factory: portalFactory,
        teeRegistry: EthAddress.fromString(local.bridgeFactory.teeRegistry),
        args: {
          underlying: EthAddress.fromString(underlying),
          txAmountCap,
          rate: CAPS_RATE,
          globalLimit: CAPS_GLOBAL_LIMIT,
        },
        wallet,
        from: from.getAddress(),
      })
      return { portal: deployed.portal.address, l2Token: deployed.l2Token.toString() }
    }
    // The roots' executors charge no withdrawal fee, and neither does the one the sandbox adds.
    const plainExecutorOf = (bridgePortal: EthAddress) =>
      deployPlainWithdrawalExecutor(
        extendedClient,
        bridgePortal,
        0n,
        EthAddress.ZERO,
        owner,
        priceFeed,
      )

    const sky: SkyBridge | undefined = params.sky
      ? await deploySkyBridge({
          client: extendedClient,
          owner,
          dai: token,
          daiPortal: portal.toString() as Address,
          priceFeed,
          deployPortal,
        })
      : undefined
    const skyRows: Pick<OxideSandboxOutputs, "bridges" | "features"> = {}
    if (sky) {
      await addSkyRow(walletClient, publicClient, forwardingTable, sky, {
        depositSIPAFactory: factories.depositSIPAFactory,
        sweepTip: DEPOSIT_SWEEP_FEE,
      })
      const plain = await plainExecutorOf(EthAddress.fromString(sky.portal))
      Object.assign(
        skyRows,
        skyOutputs({
          daiRow: DAI_ROW,
          bridge: {
            key: SKY_ROW,
            token: sky.sUsds,
            portal: sky.portal,
            l2Token: sky.l2Token,
            deployedAtBlock: sky.deployedAtBlock,
            depositSubsidy: (await depositSubsidyOf(EthAddress.fromString(sky.portal))).toString(),
            withdrawalSubsidy: plain.withdrawalSubsidy.toString(),
            proverSubsidy: sky.proverSubsidy,
            plainWithdrawalExecutor: plain.executor.toString(),
          },
          skyWithdrawalExecutor: sky.skyWithdrawalExecutor,
          skyEscrowFactory: sky.skyEscrowFactory,
        }),
      )
    }
    // WETH's row takes deposit SIPAs alone, with no beneficiary fee. Its bridge has the periphery every bridge has; a
    // withdrawal as ETH names the deployment's executor in its burn, which a Portal pays as it pays any executor.
    const wethRows: Pick<OxideSandboxOutputs, "bridges" | "features"> = {}
    if (params.weth) {
      const weth = await deployWethBridge({ client: extendedClient, owner, deployPortal })
      await addForwardingTableRow(walletClient, publicClient, forwardingTable, {
        token: weth.weth,
        portal: weth.portal,
        factories: [
          {
            sipaFactory: factories.depositSIPAFactory,
            beneficiaryFee: 0n,
            sweepTip: WETH_DEPOSIT_SWEEP_TIP,
          },
        ],
      })
      const wethPortal = EthAddress.fromString(weth.portal)
      const plain = await plainExecutorOf(wethPortal)
      wethRows.bridges = [
        {
          key: WETH_ROW,
          token: weth.weth,
          portal: weth.portal,
          l2Token: weth.l2Token,
          deployedAtBlock: weth.deployedAtBlock,
          depositSubsidy: (await depositSubsidyOf(wethPortal)).toString(),
          withdrawalSubsidy: plain.withdrawalSubsidy.toString(),
          proverSubsidy: weth.proverSubsidy,
          plainWithdrawalExecutor: plain.executor.toString(),
        },
      ]
      wethRows.features = { [MULTI_STEP_KEY]: weth.multiStep }
    }
    const bridges = [...(skyRows.bridges ?? []), ...(wethRows.bridges ?? [])]
    const features = { ...skyRows.features, ...wethRows.features }
    return {
      bridgeKey: DAI_ROW,
      ...(bridges.length > 0 ? { bridges } : {}),
      ...(Object.keys(features).length > 0 ? { features } : {}),
      token,
      registry: root.accounts.nameRegistry,
      accountMetadataRegistry: root.accounts.accountMetadataRegistry,
      accountFactory: root.accounts.accountFactory,
      paymaster,
      ...factories,
      sipaResolver: root.nameCore.resolver!,
      resolverProofVerifier: root.nameCore.resolverVerifier!,
      zkTranscriptLib: root.nameCore.resolverTranscript,
      registrationController: root.nameCore.registrationController,
      namePortal: root.nameCore.namePortal,
      certManager: local.certManager,
      nitroValidator: local.nitroValidator,
      frozenNotesRefundVerifier: local.bridgeFactory.frozenNotesVerifier,
      frozenDepositsRefundVerifier: local.bridgeFactory.frozenDepositsVerifier,
      unprocessedDepositRefundVerifier: local.bridgeFactory.unprocessedDepositVerifier,
      portal: portal.toString(),
      forwardingTable,
      feeToken: token,
      depositSIPAImplementation: root.nameCore["depositSIPAFactory.IMPLEMENTATION"],
      registrationSIPAImplementation: root.nameCore["registrationSIPAFactory.IMPLEMENTATION"],
      addPasskeySIPAImplementation: root.nameCore["addPasskeySIPAFactory.IMPLEMENTATION"],
      depositSubsidy: depositSubsidy.toString(),
      withdrawalSubsidy: dai["plainWithdrawalExecutor.SUBSIDY"]!,
      proverSubsidy: dai.proverSubsidy!,
      plainWithdrawalExecutor: dai.plainWithdrawalExecutor!,
      stablecoinWithdrawalExecutor: dai.stablecoinWithdrawalExecutor,
      stablecoinWithdrawalSubsidy: dai.stablecoinWithdrawalSubsidy,
      fpcFunder: dai.fpcFunder,
      firstProverProofSubmitter: dai.firstProverProofSubmitter,
      operationExecutor: operationExecutor.toString(),
      swapEscrowFactoryV2,
      l2Token: dai.l2Token!,
      l2Broadcaster: l2Broadcaster.address.toString(),
      rollupVersion: String(nodeInfo.rollupVersion),
    }
  } finally {
    await wallet.stop()
  }
}

/**
 * The old path: the sandbox's own stack, deployed contract by contract. A portal roll (rollSandboxPortal.ts), a band
 * that adopts another's shared contracts, and a mainnet fork still take it, until Oxide's run_local_bridges can take
 * an underlying already on the L1 and adopt an earlier generation's shared contracts. The E2E world takes it too
 * (OXIDE_SANDBOX_OLD_PATH=1), until the roots' CLIs can deploy on its in-process L1. Every other deploy runs on the
 * roots (deploySandboxOnRoots).
 */
export async function deployLocalOxideSandbox(params: {
  l1RpcUrl: string
  aztecNodeUrl: string
  /** The enclave image this deployment's TeeRegistry admits. */
  pcr0: Buffer
  /** Adopt these shared L1 contracts (the source band's) instead of deploying them. */
  adoptShared?: SharedAddresses
  /** With `adoptShared`: keep only its accounts and token, and deploy a new verifier, NamePortal and controller. */
  newNameCore?: boolean
  /** Deploy Sky savings as the deployment's second bridge. */
  sky: boolean
  /** Vault holdings, each a bridge of its shares; with any, the executor they move through. */
  vaults: readonly SandboxVault[]
}): Promise<OxideSandboxOutputs> {
  console.log(
    params.adoptShared
      ? "Deploying per-generation oxide stack (adopting shared L1)."
      : "Deploying local oxide sandbox stack.",
  )

  const relayerKey = env("L1_PRIVATE_KEY", DEFAULT_RELAYER_KEY) as Hex
  const domainOwnerKey = env(
    "OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY",
    DEFAULT_DOMAIN_OWNER_KEY,
  ) as Hex
  const paymasterSignerKey = env(
    "OXIDE_ACCOUNT_PAYMASTER_SIGNER_PRIVATE_KEY",
    DEFAULT_PAYMASTER_SIGNER_KEY,
  ) as Hex
  const bundlerKey = env("OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY", DEFAULT_BUNDLER_KEY) as Hex

  const publicClient = anvilPublicClient(params.l1RpcUrl)
  const deployer = privateKeyToAccount(relayerKey)
  const walletClient = createWalletClient({
    account: deployer,
    chain: foundry,
    transport: http(params.l1RpcUrl),
  })
  const extendedClient = createExtendedL1Client([params.l1RpcUrl], relayerKey, foundry)

  const nodeInfo = await nodeOnL1(params.l1RpcUrl, params.aztecNodeUrl)
  const l1 = nodeInfo.l1ContractAddresses
  const owner = EthAddress.fromString(deployer.address)

  const forkedSky = await readForkSky(publicClient)
  if (forkedSky) await wardDevAccounts(publicClient, [forkedSky.dai, forkedSky.usds])
  const adopted = params.adoptShared?.token
  if (params.sky && forkedSky && adopted && adopted.toLowerCase() !== forkedSky.dai.toLowerCase())
    throw new Error(`a fork's Sky converts mainnet DAI, not the adopted fee token ${adopted}`)

  // Shared L1 contracts: adopt the source band's set (both bands then share one token/registry/
  // account factory set — the migration reclaim needs the exited token to be the destination portal's
  // underlying), or deploy fresh when running a standalone band.
  let shared =
    params.adoptShared ??
    (await deploySharedContracts({
      l1RpcUrl: params.l1RpcUrl,
      relayerKey,
      paymasterSignerKey,
      bundlerKey,
      domainOwnerKey,
      aztecRegistry: l1.registryAddress.toString() as Address,
      feeToken: forkedSky?.dai,
    }))
  if (params.adoptShared) {
    console.log(`Adopting shared L1 contracts (token ${shared.token}, registry ${shared.registry})`)
    // A NamePortal reaches only its own Aztec registry's rollups, so a rollup it can't reach gets
    // its own portal and controller.
    const reached = shared.namePortal
      ? await publicClient.readContract({
          address: shared.namePortal as Address,
          abi: NamePortalAbi,
          functionName: "AZTEC_REGISTRY",
        })
      : undefined
    if (params.newNameCore) {
      console.log("Deploying a new name-core on the adopted accounts")
      shared = {
        ...shared,
        ...(await deployNameCore({
          l1RpcUrl: params.l1RpcUrl,
          relayerKey,
          aztecRegistry: l1.registryAddress.toString() as Address,
          registry: shared.registry as Address,
          accountFactory: shared.accountFactory as Address,
          token: shared.token as Address,
        })),
      }
    } else if (reached && !l1.registryAddress.equals(EthAddress.fromString(reached as string))) {
      console.log("The adopted NamePortal relays to another rollup; deploying one for this rollup")
      shared = {
        ...shared,
        ...(await deployNameRelay({
          l1RpcUrl: params.l1RpcUrl,
          relayerKey,
          aztecRegistry: l1.registryAddress.toString() as Address,
          registry: shared.registry as Address,
          accountFactory: shared.accountFactory as Address,
          token: shared.token as Address,
        })),
      }
    }
  }
  const accountMetadataRegistry = shared.accountMetadataRegistry
  const token = shared.token

  console.log("Deploying L1 TEE registry and portal factory (per-generation)...")
  const rollupVersion = BigInt(nodeInfo.rollupVersion)
  const aztecRegistry = EthAddress.fromString(l1.registryAddress.toString())
  const frozenNotesRefundVerifier = await deployFrozenNotesRefundVerifier(extendedClient)
  const frozenDepositsRefundVerifier = await deployFrozenDepositsRefundVerifier(extendedClient)
  const unprocessedDepositRefundVerifier = await deployUnprocessedDepositRefundVerifier(
    extendedClient,
  )
  const nitroValidator = EthAddress.fromString(shared.nitroValidator)
  const certManager = await mockCertManagerOf(extendedClient, nitroValidator)
  const teeRegistry = await deployTeeRegistry(extendedClient, {
    pcr0Hash: hashPcr0(params.pcr0),
    certManager,
    nitroValidator,
    registry: aztecRegistry,
    rollupVersion,
  })
  const portalFactory = await deployPortalFactory(extendedClient, {
    owner,
    teeRegistry: teeRegistry.address,
    registry: aztecRegistry,
    rollupVersion,
    verifiers: {
      frozenNotes: frozenNotesRefundVerifier,
      frozenDeposits: frozenDepositsRefundVerifier,
      unprocessedDeposit: unprocessedDepositRefundVerifier,
    },
  })

  const {
    node: deployNode,
    wallet,
    from,
    paymentMethod,
  } = await createAztecDeploymentWallet(params.aztecNodeUrl)
  try {
    await ensureSponsoredFpcPublished({ node: deployNode, wallet, from, paymentMethod })
    // Every bridge of the deployment comes from its one factory and shares its TeeRegistry.
    const deployPortal = (underlying: string) =>
      deployPortalWithToken({
        client: extendedClient,
        factory: portalFactory,
        teeRegistry: teeRegistry.address,
        args: {
          underlying: EthAddress.fromString(underlying),
          txAmountCap: SANDBOX_TX_AMOUNT_CAP,
          rate: CAPS_RATE,
          globalLimit: CAPS_GLOBAL_LIMIT,
        },
        wallet,
        from: from.getAddress(),
      })
    console.log("Publishing the L2 OxideToken and deploying its portal...")
    const { portal: portalContract, l2Token } = await deployPortal(token)

    const priceFeed = await deployMockPriceFeed(extendedClient)
    await etchRelayerPriceFeed(publicClient, priceFeed)
    const sky: SkyBridge | undefined = params.sky
      ? await deploySkyBridge({
          client: extendedClient,
          owner,
          dai: token as Address,
          daiPortal: portalContract.address.toString() as Address,
          priceFeed,
          deployPortal: async (underlying) => {
            const deployed = await deployPortal(underlying)
            return { portal: deployed.portal.address, l2Token: deployed.l2Token.toString() }
          },
          existing: forkedSky,
        })
      : undefined
    const vaults = await deployVaults({
      client: extendedClient,
      owner: deployer.address,
      asset: token as Address,
      vaults: params.vaults,
      deployPortal: async (underlying) => {
        const deployed = await deployPortal(underlying)
        return {
          portal: deployed.portal.address.toString() as Address,
          l2Token: deployed.l2Token.toString(),
        }
      },
    })

    console.log("Deploying the portal's L1 periphery (per-generation)...")
    // A forwarding table routes this generation's SIPAs, one row per token, at each factory's sweep tip. Each factory
    // pins the table, so the table lists no rows until the factories exist. Only the fee token registers.
    const forwardingTable = await deployForwardingTable(walletClient, publicClient, {
      owner: deployer.address,
      rollupVersion,
      beneficiary: feeBeneficiary(),
      rows: [],
    })
    if (!shared.namePortal || !shared.registrationController)
      throw new Error(
        "The SIPA factories need a NamePortal and a controller; none in the shared set",
      )
    const names = {
      accountFactory: shared.accountFactory as Address,
      nameRegistry: shared.registry as Address,
      namePortal: shared.namePortal as Address,
      forwardingTable,
    }
    const factories: SIPAFactories = {
      depositSIPAFactory: await deployDepositSIPAFactory(
        walletClient,
        publicClient,
        forwardingTable,
      ),
      registrationSIPAFactory: await deployRegistrationSIPAFactory(
        walletClient,
        publicClient,
        names,
      ),
      addPasskeySIPAFactory: await deployAddPasskeySIPAFactory(walletClient, publicClient, names),
    }
    const depositSweepTip = BigInt(env("OXIDE_SANDBOX_DEPOSIT_FEE", String(DEPOSIT_SWEEP_FEE)))
    await addForwardingTableRow(walletClient, publicClient, forwardingTable, {
      token: token as Address,
      portal: portalContract.address.toString() as Address,
      factories: [
        {
          sipaFactory: factories.depositSIPAFactory,
          beneficiaryFee: 0n,
          sweepTip: depositSweepTip,
        },
        {
          sipaFactory: factories.registrationSIPAFactory,
          beneficiaryFee: 0n,
          sweepTip: registrationSweepFee(),
        },
        {
          sipaFactory: factories.addPasskeySIPAFactory,
          beneficiaryFee: 0n,
          sweepTip: ADD_PASSKEY_SWEEP_FEE,
        },
      ],
    })
    if (sky) {
      await addSkyRow(walletClient, publicClient, forwardingTable, sky, {
        depositSIPAFactory: factories.depositSIPAFactory,
        sweepTip: depositSweepTip,
      })
    }
    const sipaResolver = await bindNameCore(walletClient, publicClient, {
      registry: shared.registry as Address,
      registrationController: shared.registrationController as Address,
      verifier: shared.resolverProofVerifier as Address,
      factories,
    })
    const [
      { depositSIPAImplementation, registrationSIPAImplementation },
      addPasskeySIPAImplementation,
    ] = await Promise.all([
      readSIPAImplementations(publicClient, factories),
      readSIPAImplementation(publicClient, factories.addPasskeySIPAFactory),
    ])
    // Stateless; the relayer submits sweeps/finalizations through it and hard-requires its
    // manifest entry at boot.
    const operationExecutor = await deployOperationExecutor(extendedClient)
    // One per row. Only DAI's is configured and funded: the wallet offers a backup passkey only where its subsidy
    // reads as live. The sandbox relayer runs --allow-unprofitable, so it sweeps whether or not a subsidy pays.
    const depositSubsidyOf = (portal: EthAddress) =>
      deployDepositSubsidy(
        extendedClient,
        owner,
        portal,
        operationExecutor,
        priceFeed,
        defaultSweepGasCeilings(factories),
      )
    const depositSubsidy = await depositSubsidyOf(portalContract.address)
    await configureSandboxDepositSubsidy(extendedClient, publicClient, {
      depositSubsidy,
      token: token as Address,
      priceFeed,
      addPasskeySIPAFactory: factories.addPasskeySIPAFactory,
    })
    console.log(`SIPA factories deployed; DAI deposit subsidy configured and funded`)
    // The deployed bridges' fee by default, paid to the stand-in FPC funder.
    // OXIDE_SANDBOX_WITHDRAWAL_FEE=0 deploys a fee-free executor.
    const withdrawalFee = BigInt(env("OXIDE_SANDBOX_WITHDRAWAL_FEE", DEFAULT_WITHDRAWAL_FEE))
    const { executor: plainWithdrawalExecutor, withdrawalSubsidy } =
      await deployPlainWithdrawalExecutor(
        extendedClient,
        portalContract.address,
        withdrawalFee,
        withdrawalFee > 0n ? EthAddress.fromString(feeBeneficiary()) : EthAddress.ZERO,
        owner,
        priceFeed,
      )
    // The Portal's second executor, which the wallet's direct withdrawals pay; its subsidy relays them.
    const stablecoinWithdrawalExecutor = await deployStablecoinWithdrawalExecutor(
      extendedClient,
      portalContract.address,
      withdrawalFee,
      withdrawalFee > 0n ? EthAddress.fromString(feeBeneficiary()) : EthAddress.ZERO,
      priceFeed,
    )
    const stablecoinWithdrawalSubsidy = await deployStablecoinWithdrawalSubsidy(
      extendedClient,
      owner,
      stablecoinWithdrawalExecutor,
      operationExecutor,
      priceFeed,
    )
    await configureSandboxStablecoinWithdrawalSubsidy(extendedClient, publicClient, {
      subsidy: stablecoinWithdrawalSubsidy,
      token: token as Address,
    })
    const proverSubsidy = await deployProverSubsidy(extendedClient, owner, portalContract.address)
    const swapEscrowFactoryV2 = await deploySwapOnWithdrawStack(
      extendedClient,
      publicClient,
      token as Address,
    )

    console.log("Deploying the L2 Broadcaster...")
    const { contract: l2Broadcaster } = await BroadcasterContract.deploy(
      wallet,
      await getBroadcasterArtifact(),
    ).send({
      from: from.getAddress(),
      fee: { paymentMethod },
    })

    // Every bridge deploys its own plain executor. The Sky executor serves the sUSDS Portal beside it, as a feature.
    const sUsdsPlain =
      sky &&
      (await deployPlainWithdrawalExecutor(
        extendedClient,
        EthAddress.fromString(sky.portal),
        withdrawalFee,
        withdrawalFee > 0n ? EthAddress.fromString(feeBeneficiary()) : EthAddress.ZERO,
        owner,
        priceFeed,
      ))
    const skyRows: Pick<OxideSandboxOutputs, "bridges" | "features"> =
      sky && sUsdsPlain
        ? skyOutputs({
            daiRow: DAI_ROW,
            bridge: {
              key: SKY_ROW,
              token: sky.sUsds,
              portal: sky.portal,
              l2Token: sky.l2Token,
              deployedAtBlock: sky.deployedAtBlock,
              depositSubsidy: (
                await depositSubsidyOf(EthAddress.fromString(sky.portal))
              ).toString(),
              withdrawalSubsidy: sUsdsPlain.withdrawalSubsidy.toString(),
              proverSubsidy: sky.proverSubsidy,
              plainWithdrawalExecutor: sUsdsPlain.executor.toString(),
            },
            skyWithdrawalExecutor: sky.skyWithdrawalExecutor,
            skyEscrowFactory: sky.skyEscrowFactory,
            variables: forkedSky && skyVariables(forkedSky),
          })
        : {}
    // Each vault's bridge has its own periphery, as every bridge does; its moves run through the
    // deployment's executor.
    const vaultBridges: SandboxBridgeOutputs[] = []
    for (const vault of vaults) {
      const portal = EthAddress.fromString(vault.portal)
      const plain = await deployPlainWithdrawalExecutor(
        extendedClient,
        portal,
        withdrawalFee,
        withdrawalFee > 0n ? EthAddress.fromString(feeBeneficiary()) : EthAddress.ZERO,
        owner,
        priceFeed,
      )
      vaultBridges.push({
        key: vault.tag,
        token: vault.token,
        portal: vault.portal,
        l2Token: vault.l2Token,
        deployedAtBlock: vault.deployedAtBlock,
        depositSubsidy: (await depositSubsidyOf(portal)).toString(),
        withdrawalSubsidy: plain.withdrawalSubsidy.toString(),
        proverSubsidy: (await deployProverSubsidy(extendedClient, owner, portal)).toString(),
        plainWithdrawalExecutor: plain.executor.toString(),
      })
    }
    const vaultFeatures = Object.fromEntries(
      vaults.map((vault) => [
        vaultFeatureKey(vault.tag),
        vaultFeature({ base: DAI_ROW, held: vault.tag, conversion: vault.conversion }),
      ]),
    )
    // With no vault, an L1 that holds mainnet's contracts still gets the executor its Sky moves and ETH payouts
    // run through, deployed contract by contract: the E2E world's in-process L1 runs no Etherplan.
    const multiStep =
      vaults.length > 0
        ? await deployMultiStep({
            client: publicClient,
            rpcUrl: params.l1RpcUrl,
            deployerKey: relayerKey,
            deployer: deployer.address,
            stateRoot: ETHERPLAN_STATE_DIR,
            externals: forkedSky && mainnetExternals(),
            skyDaiUsds: forkedSky?.daiUsds,
          })
        : forkedSky
        ? await deployMultiStepContracts({
            client: extendedClient,
            externals: mainnetExternals(),
            skyDaiUsds: forkedSky.daiUsds,
          })
        : undefined

    const bridges = [...(skyRows.bridges ?? []), ...vaultBridges]
    const features = {
      ...skyRows.features,
      ...(multiStep ? { [MULTI_STEP_KEY]: multiStep } : {}),
      ...vaultFeatures,
    }

    return {
      bridgeKey: DAI_ROW,
      ...(bridges.length > 0 ? { bridges } : {}),
      ...(Object.keys(features).length > 0 ? { features } : {}),
      token: shared.token,
      registry: shared.registry,
      accountMetadataRegistry,
      accountFactory: shared.accountFactory,
      paymaster: shared.paymaster,
      ...factories,
      sipaResolver,
      resolverProofVerifier: shared.resolverProofVerifier,
      zkTranscriptLib: shared.zkTranscriptLib,
      registrationController: shared.registrationController,
      namePortal: shared.namePortal,
      certManager: certManager.toString(),
      nitroValidator: shared.nitroValidator,
      frozenNotesRefundVerifier: frozenNotesRefundVerifier.toString(),
      frozenDepositsRefundVerifier: frozenDepositsRefundVerifier.toString(),
      unprocessedDepositRefundVerifier: unprocessedDepositRefundVerifier.toString(),
      portal: portalContract.address.toString(),
      forwardingTable,
      feeToken: shared.token,
      depositSIPAImplementation,
      registrationSIPAImplementation,
      addPasskeySIPAImplementation,
      depositSubsidy: depositSubsidy.toString(),
      withdrawalSubsidy: withdrawalSubsidy.toString(),
      proverSubsidy: proverSubsidy.toString(),
      plainWithdrawalExecutor: plainWithdrawalExecutor.toString(),
      stablecoinWithdrawalExecutor: stablecoinWithdrawalExecutor.toString(),
      stablecoinWithdrawalSubsidy: stablecoinWithdrawalSubsidy.toString(),
      operationExecutor: operationExecutor.toString(),
      swapEscrowFactoryV2,
      l2Token: l2Token.toString(),
      l2Broadcaster: l2Broadcaster.address.toString(),
      rollupVersion: String(nodeInfo.rollupVersion),
    }
  } finally {
    await wallet.stop()
  }
}

const SANDBOX_CLAIM_FPC_SALT = "0x0000000000000000000000000000000000000000636c61696d5f6670635f7633"

/** The ClaimFPC counterfactual oxide's funder would pay: the sandbox publishes the pair itself. */
async function sandboxClaimFpcPin(): Promise<{
  fpcBeneficiary: string
  fpcBeneficiarySalt: string
}> {
  const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc)
  const instance = await getClaimFpcInstance(
    artifact,
    await claimFpcPasswordHash(SANDBOX_CLAIM_FPC_PASSWORD),
    Fr.fromHexString(SANDBOX_CLAIM_FPC_SALT),
  )
  return { fpcBeneficiary: instance.address.toString(), fpcBeneficiarySalt: SANDBOX_CLAIM_FPC_SALT }
}

/** Load a manifest JSON from an http(s) URL or a local file path (adopt-shared source). */
export async function loadManifestJson(urlOrPath: string): Promise<unknown> {
  if (/^https?:\/\//i.test(urlOrPath)) {
    const res = await fetch(urlOrPath)
    if (!res.ok)
      throw new Error(`adopt-shared: manifest fetch failed (${res.status}) at ${urlOrPath}`)
    return res.json()
  }
  const path = resolve(urlOrPath)
  if (!existsSync(path)) throw new Error(`adopt-shared: manifest file not found at ${path}`)
  return JSON.parse(readFileSync(path, "utf8"))
}

/** The resolver-service settings a deployment owns; a portal roll rewrites only these. */
export function resolverDeploymentEnv(
  outputs: OxideSandboxOutputs,
  aztecNodeUrl: string,
): Record<string, string> {
  return {
    OXIDE_RESOLVER_AZTEC_NODE_URL: aztecNodeUrl,
    OXIDE_RESOLVER_OPERATION_EXECUTOR: outputs.operationExecutor,
    OXIDE_RESOLVER_BROADCASTER_ADDRESS: outputs.l2Broadcaster,
    OXIDE_RESOLVER_DEPOSIT_SUBSIDIES: deploymentBridges(outputs)
      .map((row) => `${row.token}=${row.depositSubsidy}`)
      .join(","),
    OXIDE_RESOLVER_DEPOSIT_TOKENS: deploymentBridges(outputs)
      .map((row) => row.token)
      .join(","),
    // The watcher persists an L1 scan cursor here, and a fresh chain's tip sits behind the old
    // deployment's cursor — the watcher then refuses to scan ("chain tip N is over 64 blocks behind
    // the scan cursor M").
    OXIDE_RESOLVER_DATA_DIR: `data/sandbox-resolver.${outputs.l2Token.slice(2, 10).toLowerCase()}`,
  }
}

export { atomicWrite }

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      manifestPath: { type: "string", default: SANDBOX_MANIFEST_PATH },
      hostUrl: { type: "string" },
      writeEnv: { type: "boolean", default: true },
      help: { type: "boolean", short: "h", default: false },
    },
  })

  if (values.help) {
    console.log(`Usage:
  pnpm oxide:sandbox:deploy [--manifestPath <path>]   (default ${SANDBOX_MANIFEST_PATH})

This command deploys/configures the local oxide sandbox stack and writes the schema 5
sandbox manifest: one deployment, label "sandbox", with a DAI bridge, a Sky savings
(sUSDS) bridge and a WETH bridge in one forwarding table. Oxide's run_local_bridges deploys
the DAI bridge and zk.money's run_local_root the app on it; adopting shared contracts, or a
mainnet fork, takes the old path's own stack, which has no WETH bridge. OXIDE_SANDBOX_SKY=0,
or adopting shared contracts without OXIDE_SANDBOX_SKY=1, deploys no Sky savings, and
OXIDE_SANDBOX_WETH=0 no WETH. If every
OXIDE_SANDBOX_* output env var is already set, it skips deployment and only writes config
for the DAI bridge from those supplied addresses.`)
    return
  }

  const hostUrl = String(values.hostUrl || env("OXIDE_SANDBOX_HOST_URL", "http://localhost"))
  // Per-generation port band (dual-rollup harness): the frozen/non-canonical stack deploys with
  // PORT_OFFSET=100 so its services coexist with the canonical stack on base ports. Every port
  // stamped into the manifest and the generated .env.sandbox files must ride the same offset as
  // the launcher's computed ports.
  const portOffset = Number(env("PORT_OFFSET", "0"))
  const port = (base: number) => String(base + portOffset)
  const l1RpcUrl = env("L1_RPC_URL", DEFAULT_L1_RPC_URL)
  const aztecNodeUrl = env("AZTEC_NODE_URL", DEFAULT_AZTEC_NODE_URL)
  const chainId = env("OXIDE_SANDBOX_CHAIN_ID", DEFAULT_CHAIN_ID)
  const manifestPath = resolve(String(values.manifestPath))
  // Partial adoption: point the destination band at the source band's manifest to reuse its shared
  // L1 contracts (token/registry/accounts) and deploy only the per-generation set. Both bands then
  // share one token, so the migration's exited source token IS the destination portal's underlying.
  const adoptSharedFrom = env("OXIDE_SANDBOX_ADOPT_SHARED_FROM")
  const adoptShared = adoptSharedFrom
    ? extractSharedAddresses(await loadManifestJson(adoptSharedFrom))
    : undefined
  // Single source of truth for the TEE PCR0: the mock enclave (env), the manifest and the
  // TeeRegistry must agree on the exact same value.
  const pcr0Hex = env("OXIDE_SANDBOX_PCR0", `0x${LOCAL_DEV_PCR0.toString("hex")}`)
  const deployed = allRequiredEnvPresent()
  // A wallet scan starts at the deployment's block, so it is read before anything deploys.
  const deployedAtBlock = deployed
    ? env("OXIDE_SANDBOX_DEPLOYED_AT_BLOCK", "0")
    : String(await anvilPublicClient(l1RpcUrl).getBlockNumber())
  // Sky makes the DAI mint for its converter, which an adopted DAI's owner may not allow.
  const sky = env("OXIDE_SANDBOX_SKY", adoptShared ? "0" : "1") !== "0"
  const deploy = async (): Promise<OxideSandboxOutputs> => {
    // A band that adopts another's shared contracts, a mainnet fork, and the E2E world (OXIDE_SANDBOX_OLD_PATH=1)
    // deploy on the old path.
    if (
      adoptShared ||
      env("OXIDE_SANDBOX_OLD_PATH") === "1" ||
      (await readForkSky(anvilPublicClient(l1RpcUrl)))
    ) {
      return deployLocalOxideSandbox({
        l1RpcUrl,
        aztecNodeUrl,
        pcr0: pcr0Bytes(pcr0Hex),
        adoptShared,
        newNameCore: env("OXIDE_SANDBOX_NEW_NAME_CORE") === "1",
        sky,
        vaults:
          env("OXIDE_SANDBOX_VAULTS", adoptShared ? "0" : "1") !== "0" ? readSandboxVaults() : [],
      })
    }
    if (env("OXIDE_SANDBOX_VAULTS", "0") !== "0") {
      throw new Error(
        "OXIDE_SANDBOX_VAULTS: a deploy on the roots has no vault, as run_local_root deploys no multistep feature",
      )
    }
    return deploySandboxOnRoots({
      l1RpcUrl,
      aztecNodeUrl,
      pcr0: pcr0Bytes(pcr0Hex),
      sky,
      weth: env("OXIDE_SANDBOX_WETH", "1") !== "0",
    })
  }
  const outputs = deployed ? envOutputs() : await deploy()
  const resolverGatewayUrl = requireHttpUrl(
    "OXIDE_SANDBOX_RESOLVER_GATEWAY_URL",
    `${hostUrl}:${port(5070)}/{sender}/{data}.json`,
  )
  const enclaveUrl = requireHttpUrl("OXIDE_SANDBOX_ENCLAVE_URL", `${hostUrl}:${port(5071)}/rpc`)

  const resolverOperator = await ensureSandboxResolver({
    l1RpcUrl,
    accountMetadataRegistry: outputs.accountMetadataRegistry as Address,
    forwardingTable: outputs.forwardingTable as Address,
    resolverGatewayUrl,
    adoptingShared: Boolean(adoptShared),
  })
  await ensureResolverL2AccountDeployed(aztecNodeUrl)

  const deployment = sandboxDeployment(outputs, {
    deployedAtBlock,
    enclaveUrl,
    pcr0: pcr0Hex,
    chainId,
    gitSha: env("OXIDE_SANDBOX_GIT_SHA"),
    entryPoint: env("OXIDE_SANDBOX_ENTRY_POINT", DEFAULT_ENTRY_POINT),
    ensDomain: env("OXIDE_SANDBOX_ENS_DOMAIN", "sandbox.oxide"),
    ensNode: env("OXIDE_SANDBOX_ENS_NODE"),
    resolverGatewayUrl,
    resolverOperator,
    accountServiceUrl: env("OXIDE_SANDBOX_ACCOUNT_SERVICE_URL", `${hostUrl}:${port(5060)}`),
    feeJar: feeBeneficiary(),
    ...(await sandboxClaimFpcPin()),
    frozenNotesRefundVkSha256: env("OXIDE_SANDBOX_FROZEN_NOTES_REFUND_VK_SHA256"),
    frozenDepositsRefundVkSha256: env("OXIDE_SANDBOX_FROZEN_DEPOSIT_REFUND_VK_SHA256"),
    unprocessedDepositRefundVkSha256: env("OXIDE_SANDBOX_UNPROCESSED_DEPOSIT_REFUND_VK_SHA256"),
  })
  const manifest = sandboxManifest([deployment])
  for (const bridge of deployment.bridges) sandboxTuple(manifest, bridge.portal)
  atomicWrite(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)

  if (values.writeEnv) {
    atomicWrite(
      ACCOUNT_SERVICE_ENV_PATH,
      envFile(
        accountServiceSandboxEnv({
          port: port(5060),
          configServiceBaseUrl: `${hostUrl}:${SERVICE_PORTS.configService}`,
          l1RpcUrl,
          domainOwnerPrivateKey: env(
            "OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY",
            DEFAULT_DOMAIN_OWNER_KEY,
          ),
          // The controller itself reaches the service through the sandbox manifest; with one
          // present the standard SignedTerms schedule is required (no silent-free fallback) —
          // quote the same min/fee the controller was deployed with, and the earned schedule at
          // the sweep fee the RegistrationSIPA was deployed with.
          registrationTerms: outputs.registrationController ? registrationAmounts() : undefined,
          goldenTicketThreshold: env(
            "OXIDE_SANDBOX_GOLDEN_TICKET_THRESHOLD",
            SANDBOX_GOLDEN_TICKET_THRESHOLD,
          ),
        }),
      ),
    )
    atomicWrite(
      RELAYER_ENV_PATH,
      envFile({
        NETWORK: "sandbox",
        AZTEC_NODE_URL: aztecNodeUrl,
        L1_RPC_URL: l1RpcUrl,
        OXIDE_ENV_REGISTRY_URL: env(
          "OXIDE_ENV_REGISTRY_URL",
          `${hostUrl}:${SERVICE_PORTS.configService}/oxide/sandbox.json`,
        ),
        OXIDE_PORTAL: outputs.portal,
        // Sandbox baseline is deposits-only (no enclave yet); run.sh passes --modes explicitly and
        // the relayer reads the subsidy managers from the pinned entry — this value just documents
        // the default.
        OXIDE_RELAYER_MODES: "l1-operations",
        OXIDE_RELAYER_ALLOW_UNPROFITABLE: "true",
        L1_PRIVATE_KEY: env("L1_PRIVATE_KEY", DEFAULT_RELAYER_KEY),
      }),
    )
    const sponsoredFpcAddress = (await getSponsoredFPCInstance()).address.toString()
    atomicWrite(
      RESOLVER_ENV_PATH,
      envFile({
        ...resolverDeploymentEnv(outputs, aztecNodeUrl),
        OXIDE_RESOLVER_L1_RPC_URL: l1RpcUrl,
        OXIDE_RESOLVER_NAME_REGISTRY_ADDRESS: outputs.registry,
        OXIDE_RESOLVER_ADDRESS: outputs.sipaResolver,
        OXIDE_RESOLVER_L2_ACCOUNT_SECRET: env(
          "OXIDE_RESOLVER_L2_ACCOUNT_SECRET",
          DEFAULT_RESOLVER_L2_ACCOUNT_SECRET,
        ),
        OXIDE_RESOLVER_L2_ACCOUNT_SALT: env(
          "OXIDE_RESOLVER_L2_ACCOUNT_SALT",
          DEFAULT_RESOLVER_L2_ACCOUNT_SALT,
        ),
        OXIDE_RESOLVER_HTTP_HOST: "0.0.0.0",
        OXIDE_RESOLVER_HTTP_PORT: port(5070),
        // Must be the same keypair registered as this resolver's stealthPublicKey (see
        // ensureSandboxResolver) — the gateway proves with this key, and Registry.resolveWithProof
        // binds the proof's resolver pubkey to the on-chain record.
        OXIDE_RESOLVER_PRIVATE_KEY: env("OXIDE_RESOLVER_PRIVATE_KEY", DEFAULT_RESOLVER_PRIVATE_KEY),
        OXIDE_RESOLVER_SPONSORED_FPC_ADDRESS: sponsoredFpcAddress,
        // The gateway's rate limit is a shared store or nothing; `all` mode refuses to boot without one.
        OXIDE_RESOLVER_REDIS_URL: env("OXIDE_RESOLVER_REDIS_URL", "redis://localhost:6379"),
      }),
    )
    atomicWrite(
      MOCK_TEE_ENV_PATH,
      envFile({
        PORTAL_ADDRESS: outputs.portal,
        L1_CHAIN_ID: chainId,
        L2_TOKEN_ADDRESS: outputs.l2Token,
        ROLLUP_VERSION: outputs.rollupVersion,
        OXIDE_TEE_LISTEN_PORT: port(5001),
        OXIDE_PROXY_HTTP_PORT: port(5071),
        OXIDE_PROXY_TCP_PORT: port(5001),
        // Same value as the manifest's `pcr0` (see pcr0Hex above): the PCR0 the TeeRegistry admits.
        OXIDE_LOCAL_DEV_PCR0_HEX: pcr0Hex,
      }),
    )
  }

  console.log(`Wrote oxide sandbox manifest: ${manifestPath}`)
  console.log(
    `Manifest URL (once config-service serves it): ` +
      `${hostUrl}:${SERVICE_PORTS.configService}/oxide/sandbox.json`,
  )
}

// Run only when executed directly (`tsx scripts/deploySandboxOxide.ts`), not when imported for its
// exported helpers (e.g. the standalone SponsoredFPC publish script), so importing never redeploys.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack || error.message : error)
    process.exit(1)
  })
}
