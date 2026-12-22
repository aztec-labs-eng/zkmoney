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
const DEFAULT_FEE_BENEFICIARY = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
const DEFAULT_WITHDRAWAL_FEE = "100000000000000000"
const feeBeneficiary = () =>
  env("OXIDE_SANDBOX_FEE_BENEFICIARY", DEFAULT_FEE_BENEFICIARY) as Address
export const anvilPublicClient = (l1RpcUrl: string, opts: { ccipRead?: false } = {}) =>
  createPublicClient({ chain: foundry, transport: http(l1RpcUrl), pollingInterval: 100, ...opts })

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

const registrationAmounts = (): SandboxRegistrationAmounts => ({
  min: registrationScheduleMin(),
  fee: registrationScheduleFee(),
  ask: registrationAsk(),
  earnedMin: registrationEarnedMin(),
  sweepFee: registrationEarnedFee(),
  earnedAsk: registrationEarnedAsk(),
})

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
const DEFAULT_RESOLVER_PRIVATE_KEY =
  "0xf623912686577ff1637a96581f2954966a96a8b4bc5710bb4ff52ff70af524b7"
const ONE_TOKEN = 10n ** 18n
export const CAPS_RATE = ONE_TOKEN
export const CAPS_GLOBAL_LIMIT = 500_000n * ONE_TOKEN
export const SANDBOX_TX_AMOUNT_CAP = 5166n * ONE_TOKEN

const LOCAL_DEV_PCR0 = createHash("sha384").update("oxide-sandbox-pcr0").digest()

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
  { env: "OXIDE_SANDBOX_NITRO_VALIDATOR", field: "nitroValidator", pattern: L1_ADDRESS },
  {
    env: "OXIDE_SANDBOX_OPERATION_EXECUTOR",
    field: "operationExecutor",
    pattern: L1_ADDRESS,
  },
  {
    env: "OXIDE_SANDBOX_REGISTRATION_CONTROLLER",
    field: "registrationController",
    pattern: L1_ADDRESS,
  },
  { env: "OXIDE_SANDBOX_SIPA_RESOLVER", field: "sipaResolver", pattern: L1_ADDRESS },
  {
    env: "OXIDE_SANDBOX_ACCOUNT_METADATA_REGISTRY",
    field: "accountMetadataRegistry",
    pattern: L1_ADDRESS,
  },
]

export type { OxideSandboxOutputs }

const DAI_ROW = "dai"
const SKY_ROW = "susds"
const SKY_DEPOSIT_BENEFICIARY_FEE = () =>
  BigInt(env("OXIDE_SANDBOX_SKY_BENEFICIARY_FEE", String(10n ** 16n)))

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
  const publicKey = privateKeyToAccount(privateKey).publicKey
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

export async function ensureResolverL2AccountDeployed(aztecNodeUrl: string): Promise<void> {
  const secret = env("OXIDE_RESOLVER_L2_ACCOUNT_SECRET", DEFAULT_RESOLVER_L2_ACCOUNT_SECRET)
  const salt = env("OXIDE_RESOLVER_L2_ACCOUNT_SALT", DEFAULT_RESOLVER_L2_ACCOUNT_SALT)
  const accountSecret = Fr.fromString(secret)
  const expected = await resolverL2Address()
  const { wallet, paymentMethod } = await createAztecDeploymentWallet(aztecNodeUrl)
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
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes("Existing nullifier")) {
      console.log(`Resolver L2 account already deployed at ${expected} (existing nullifier).`)
      return
    }
    throw error
  }
}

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

async function deployMockPriceFeed(client: ExtendedViemWalletClient): Promise<EthAddress> {
  const { address } = await deployL1Contract(
    client,
    MockV3AggregatorAbi,
    MockV3AggregatorBytecode,
    [8, 3000_00000000n],
  )
  return address
}

const SANDBOX_SUBSIDY_FUNDING = 10_000n * 10n ** 18n
const SANDBOX_SUBSIDY_MIN_CREDITED = 10n ** 17n
const SANDBOX_SUBSIDY_GAS_PRICE_FLOOR = 10n ** 10n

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

const SANDBOX_STABLECOIN_WITHDRAWAL_MAX_SUBSIDY = 135n * 10n ** 17n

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

const STABLE_DECIMALS = 6
const ONE_STABLE = 10n ** BigInt(STABLE_DECIMALS)
const SWAP_STABLE_RATE = (99n * ONE_STABLE) / 100n
const SWAP_ETH_USD_PRICE = 3000_00000000n
const SWAP_ETH_RATE = 10n ** 18n / 3000n
const SWAP_ROUTER_WETH_RATE = (SWAP_ETH_RATE * ONE_TOKEN) / ONE_STABLE
const SWAP_ROUTER_TOKEN_LIQUIDITY = 1_000_000n * ONE_STABLE
const SWAP_ROUTER_ETH_LIQUIDITY = (CAPS_GLOBAL_LIMIT * SWAP_ETH_RATE) / ONE_TOKEN
const SWAP_PAIR_WETH_RESERVE = 100n * ONE_TOKEN
const SWAP_PAIR_DAI_RESERVE = 3000n * SWAP_PAIR_WETH_RESERVE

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

async function deploySharedContracts(c: {
  l1RpcUrl: string
  relayerKey: Hex
  paymasterSignerKey: Hex
  bundlerKey: Hex
  domainOwnerKey: Hex
  aztecRegistry: Address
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
    true,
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

const OXIDE_DIR = resolve(REPO_ROOT, "vendor/oxide")
const L1_DEPLOYER_DIR = resolve(REPO_ROOT, "packages/tooling/l1-deployer")
const LOCAL_BRIDGES_DIR = resolve(OXIDE_DIR, "dist/sandbox-bridges")
const LOCAL_ROOT_DIR = resolve(L1_DEPLOYER_DIR, "out/sandbox-root")
const BUILT_OXIDE_TOKEN = resolve(
  REPO_ROOT,
  "packages/contracts/src/artifacts/target/oxide_token_contract/oxide_token_contract-OxideToken.json",
)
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

export async function deploySandboxOnRoots(params: {
  l1RpcUrl: string
  aztecNodeUrl: string
  pcr0: Buffer
  sky: boolean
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

export async function deployLocalOxideSandbox(params: {
  l1RpcUrl: string
  aztecNodeUrl: string
  pcr0: Buffer
  adoptShared?: SharedAddresses
  newNameCore?: boolean
  sky: boolean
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
    const operationExecutor = await deployOperationExecutor(extendedClient)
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
  const portOffset = Number(env("PORT_OFFSET", "0"))
  const port = (base: number) => String(base + portOffset)
  const l1RpcUrl = env("L1_RPC_URL", DEFAULT_L1_RPC_URL)
  const aztecNodeUrl = env("AZTEC_NODE_URL", DEFAULT_AZTEC_NODE_URL)
  const chainId = env("OXIDE_SANDBOX_CHAIN_ID", DEFAULT_CHAIN_ID)
  const manifestPath = resolve(String(values.manifestPath))
  const adoptSharedFrom = env("OXIDE_SANDBOX_ADOPT_SHARED_FROM")
  const adoptShared = adoptSharedFrom
    ? extractSharedAddresses(await loadManifestJson(adoptSharedFrom))
    : undefined
  const pcr0Hex = env("OXIDE_SANDBOX_PCR0", `0x${LOCAL_DEV_PCR0.toString("hex")}`)
  const deployed = allRequiredEnvPresent()
  const deployedAtBlock = deployed
    ? env("OXIDE_SANDBOX_DEPLOYED_AT_BLOCK", "0")
    : String(await anvilPublicClient(l1RpcUrl).getBlockNumber())
  const sky = env("OXIDE_SANDBOX_SKY", adoptShared ? "0" : "1") !== "0"
  const deploy = async (): Promise<OxideSandboxOutputs> => {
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
        OXIDE_RESOLVER_PRIVATE_KEY: env("OXIDE_RESOLVER_PRIVATE_KEY", DEFAULT_RESOLVER_PRIVATE_KEY),
        OXIDE_RESOLVER_SPONSORED_FPC_ADDRESS: sponsoredFpcAddress,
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack || error.message : error)
    process.exit(1)
  })
}
