import { execFileSync } from "child_process"
import { createHash } from "crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "fs"
import { dirname, resolve } from "path"
import { fileURLToPath } from "url"
import { parseArgs } from "util"
import { extractSharedAddresses, L1_ADDRESS, type SharedAddresses } from "./sharedAddresses.js"
import { getSchnorrAccountContractAddress } from "@aztec/accounts/schnorr"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { NO_FROM } from "@aztec/aztec.js/account"
import { EthAddress as AztecEthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { deployL1Contract } from "@aztec/ethereum/deploy-l1-contract"
import type { ExtendedViemWalletClient } from "@aztec/ethereum/types"
import { EthAddress } from "@aztec/foundation/eth-address"
import {
  SponsoredFPCContract,
  SponsoredFPCContractArtifact,
} from "@aztec/noir-contracts.js/SponsoredFPC"
import { CONTRACT_SERVICE_VERSION, DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"
import { AssertedTokenContract, getHardcodedArtifact } from "@obsidion/contracts"
import { getSponsoredFPCInstance, getSponsoredFeePaymentMethod } from "@obsidion/sdk"
import { ObsidionWalletTest as ObsidionWalletTestClass } from "@obsidion/sdk/test"
import {
  MockNitroValidatorAbi,
  MockNitroValidatorBytecode,
  MockV3AggregatorAbi,
  MockV3AggregatorBytecode,
  TestERC20Abi,
  TestERC20Bytecode,
  PoolContract,
  OxidePortalContract,
  AccountRegistryAbi,
  EntryPointAbi,
  deployDepositFeeStore,
  deployEntryPoint,
  deployFrozenDepositRefundVerifier,
  deployFrozenNotesRefundVerifier,
  deployOxideAccountFactory,
  deployOperationExecutor,
  deployOxidePaymaster,
  deployOxidePortal,
  deployPool,
  deployAccountRegistryAndSIPAFactory,
  deployResolverVerifierAndZkTranscriptLib,
  deployDepositSubsidyManager,
  deployWithdrawalSubsidyManager,
  deployUnprocessedDepositRefundVerifier,
  fundPaymaster,
  readResolver,
  resolverSignup,
  updateResolverDepositPool,
  updateResolverL2Address,
} from "@oxide/l1-contracts"
import { deriveSchnorrSigningKey } from "@oxide/oxide-client/account_keys.js"
import {
  createPublicClient,
  createWalletClient,
  http,
  parseEther,
  type Address,
  type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { SIPABroadcasterContract } from "../../../vendor/oxide/yarn-project/noir-contracts.js/dest/SIPABroadcaster.js"

const L2_ADDRESS = /^0x[0-9a-fA-F]{64}$/

const DEFAULT_MANIFEST_PATH = "address-registry/sandbox.json"
const DEFAULT_REGISTRY_PATH = "address-registry/deployed-contracts.json"
const DEFAULT_VERSION = "v4"
const DEFAULT_L1_RPC_URL = "http://localhost:8545"
const DEFAULT_AZTEC_NODE_URL = "http://localhost:8080"
const DEFAULT_CHAIN_ID = "31337"
const DEFAULT_ENTRY_POINT = "0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108"
const DEFAULT_RELAYER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
const DEFAULT_DOMAIN_OWNER_KEY =
  "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a"
const DEFAULT_PAYMASTER_SIGNER_KEY =
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a"
const DEFAULT_BUNDLER_KEY = "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6"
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
const ZERO_L1 = "0x0000000000000000000000000000000000000000"
// Portal caps in RAW token units, so they have to use the decimals of the token they gate —
// TestERC20, which is 18-dp (the L2 AssertedToken mirrors it below). At a 6-dp scale the global cap
// came to 5e11 raw units, a fraction of a single token, and every realistic deposit reverted
// `Caps__GlobalLimitSurpassed`. 1 token/s, 500k global.
const ONE_TOKEN = 10n ** 18n
const CAPS_RATE = ONE_TOKEN
const CAPS_GLOBAL_LIMIT = 500_000n * ONE_TOKEN

// PCR0 for the sandbox's MockNitroValidator-backed TEE registration path. Sha384's 48-byte output
// matches the enclave-attestation PCR0 slot exactly; this is the single source of truth the
// manifest carries — the mock enclave and the registration script both read it from there rather
// than each defining their own copy (a mismatch here fails registration with UnapprovedTEEPcr0).
const LOCAL_DEV_PCR0 = createHash("sha384").update("oxide-sandbox-pcr0").digest()

// --- Forge-driven L1 (opt-in) ------------------------------------------------
// When OXIDE_SANDBOX_L1_VIA_FORGE is set, the per-generation L1 tuple (pool, portal, refund
// verifiers, deposit-subsidy-manager, operation-executor, fpc-funder) is deployed by running oxide's
// own DeployOxide.s.sol against the sandbox anvil and reading back its address manifest — the same
// forge script oxide runs for its real deploys — instead of the hand-rolled viem deploys. The forge
// project is already built earlier in the sandbox deploy flow by scripts/build-oxide-tee.mjs (yarn
// install + forge build), so no extra build step is introduced. Default off until live-validated.
const L1_CONTRACTS_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../vendor/oxide/l1-contracts",
)
const DEPLOY_OXIDE_FORGE_SCRIPT = "script/DeployOxide.s.sol:DeployOxide"
// Where DeployOxide.s.sol writes its address manifest (relative to L1_CONTRACTS_DIR, the forge cwd).
const DEPLOY_OXIDE_MANIFEST_REL = "out/oxide-deploy-manifest.json"
// FPCFunderTestnet rejects a zero L2 beneficiary. Sandbox keeps the funding cut at zero (deposits
// arrive whole), so the funder is never invoked and this beneficiary is inert — any non-zero 32-byte
// value satisfies the constructor. Overridable for parity with a real ClaimFPC beneficiary.
const DEFAULT_SANDBOX_FPC_BENEFICIARY =
  "0x0000000000000000000000000000000000000000000000000000000000000001"

function forgeL1Enabled(): boolean {
  return /^(1|true|yes)$/i.test(env("OXIDE_SANDBOX_L1_VIA_FORGE"))
}

type RequiredSpec = {
  env: string
  field: string
  pattern: RegExp
}

const REQUIRED: RequiredSpec[] = [
  { env: "OXIDE_SANDBOX_TOKEN", field: "shared.token", pattern: L1_ADDRESS },
  { env: "OXIDE_SANDBOX_REGISTRY", field: "shared.accountRegistry", pattern: L1_ADDRESS },
  { env: "OXIDE_SANDBOX_ACCOUNT_FACTORY", field: "shared.accountFactory", pattern: L1_ADDRESS },
  { env: "OXIDE_SANDBOX_PAYMASTER", field: "shared.paymaster", pattern: L1_ADDRESS },
  { env: "OXIDE_SANDBOX_SIPA_FACTORY", field: "shared.sipaFactory", pattern: L1_ADDRESS },
  { env: "OXIDE_SANDBOX_DEPOSIT_FEE_STORE", field: "shared.depositFeeStore", pattern: L1_ADDRESS },
  {
    env: "OXIDE_SANDBOX_RESOLVER_PROOF_VERIFIER",
    field: "shared.resolverProofVerifier",
    pattern: L1_ADDRESS,
  },
  { env: "OXIDE_SANDBOX_PORTAL", field: "current.portal", pattern: L1_ADDRESS },
  { env: "OXIDE_SANDBOX_POOL", field: "current.pool", pattern: L1_ADDRESS },
  {
    env: "OXIDE_SANDBOX_SUBSIDY_MANAGER",
    field: "current.depositSubsidyManager",
    pattern: L1_ADDRESS,
  },
  {
    env: "OXIDE_SANDBOX_WITHDRAWAL_SUBSIDY_MANAGER",
    field: "current.withdrawalSubsidyManager",
    pattern: L1_ADDRESS,
  },
  { env: "OXIDE_SANDBOX_L2_TOKEN", field: "current.l2Token", pattern: L2_ADDRESS },
  {
    env: "OXIDE_SANDBOX_L2_SIPA_BROADCASTER",
    field: "current.l2SipaBroadcaster",
    pattern: L2_ADDRESS,
  },
  // Required (not optionalAddress like certManager/the refund verifiers): a missing or zero
  // nitroValidator makes MockNitroValidator-backed enclave registration fail confusingly instead
  // of failing fast here.
  { env: "OXIDE_SANDBOX_NITRO_VALIDATOR", field: "shared.nitroValidator", pattern: L1_ADDRESS },
  // Required: the relayer's env-registry parse hard-requires current.operationExecutor, and its
  // L1-operations submitter sends sweep/finalization txs TO it — a manifest without one kills the
  // relayer at boot.
  {
    env: "OXIDE_SANDBOX_OPERATION_EXECUTOR",
    field: "current.operationExecutor",
    pattern: L1_ADDRESS,
  },
]

type OxideSandboxOutputs = {
  token: string
  registry: string
  accountFactory: string
  paymaster: string
  sipaFactory: string
  depositFeeStore: string
  resolverProofVerifier: string
  zkTranscriptLib?: string
  certManager?: string
  nitroValidator?: string
  frozenNotesRefundVerifier?: string
  frozenDepositRefundVerifier?: string
  unprocessedDepositRefundVerifier?: string
  portal: string
  pool: string
  subsidyManager: string
  withdrawalSubsidyManager: string
  operationExecutor: string
  fpcFunder: string
  l2Token: string
  l2SipaBroadcaster: string
  rollupVersion: string
}

/**
 * The raw-string per-version manifest shape the relayer strict-parses from `versions.<v>.current`.
 * Mirror of `VersionEntry` in
 * `vendor/oxide/yarn-project/oxide-relayer/src/config/deployment_env_manifest.ts` — that interface is
 * not exported, so it is mirrored rather than imported. Typing the sandbox manifest's `current`
 * against this turns a dropped required field (the fpcFunder omission this guards) into a compile
 * error here instead of a relayer boot crash. Keep in sync when the vendor/oxide pin moves.
 */
interface RelayerVersionEntry {
  portal: string
  l2Token: string
  rollupVersion: string
  enclaveUrl: string
  l2SipaBroadcaster: string
  depositSubsidyManager?: string
  withdrawalSubsidyManager?: string
  operationExecutor: string
  fpcFunder: string
}

/** The sandbox `versions.<v>.current`: every relayer-required field (via `RelayerVersionEntry`) plus
 *  the sandbox-only extras. Annotating the built object with this is what enforces the relayer fields. */
interface SandboxManifestVersionCurrent extends RelayerVersionEntry {
  version: string
  gitSha: string
  timestamp: string
  pool: string
  pcr0: string
  frozenNotesRefundVerifier?: string
  frozenDepositRefundVerifier?: string
  unprocessedDepositRefundVerifier?: string
  frozenNotesRefundVkSha256?: string
  frozenDepositRefundVkSha256?: string
  unprocessedDepositRefundVkSha256?: string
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

async function resolverL2Address(): Promise<Hex> {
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
 * equivalent of, so deploy it here, paid via the canonical SponsoredFPC. Idempotent: skips when
 * the node already has the instance.
 */
export async function ensureResolverL2AccountDeployed(aztecNodeUrl: string): Promise<void> {
  const secret = env("OXIDE_RESOLVER_L2_ACCOUNT_SECRET", DEFAULT_RESOLVER_L2_ACCOUNT_SECRET)
  const salt = env("OXIDE_RESOLVER_L2_ACCOUNT_SALT", DEFAULT_RESOLVER_L2_ACCOUNT_SALT)
  const accountSecret = Fr.fromString(secret)
  const expected = await resolverL2Address()
  const { node, wallet, paymentMethod } = await createAztecDeploymentWallet(aztecNodeUrl)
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
  if (await node.getContract(address)) {
    console.log(`Resolver L2 account already deployed at ${expected}`)
    return
  }
  console.log(`Deploying resolver L2 account at ${expected}...`)
  const deployMethod = await manager.getDeployMethod()
  await deployMethod.send({
    from: NO_FROM,
    universalDeploy: true,
    contractAddressSalt: Fr.fromString(salt),
    fee: { paymentMethod },
  })
  console.log("Resolver L2 account deployed.")
}

function envOutputs(): OxideSandboxOutputs {
  return {
    token: required(REQUIRED[0]),
    registry: required(REQUIRED[1]),
    accountFactory: required(REQUIRED[2]),
    paymaster: required(REQUIRED[3]),
    sipaFactory: required(REQUIRED[4]),
    depositFeeStore: required(REQUIRED[5]),
    resolverProofVerifier: required(REQUIRED[6]),
    portal: required(REQUIRED[7]),
    pool: required(REQUIRED[8]),
    subsidyManager: required(REQUIRED[9]),
    withdrawalSubsidyManager: required(REQUIRED[10]),
    l2Token: required(REQUIRED[11]),
    l2SipaBroadcaster: required(REQUIRED[12]),
    operationExecutor: required(REQUIRED[14]),
    zkTranscriptLib: optionalAddress("OXIDE_SANDBOX_ZK_TRANSCRIPT_LIB"),
    certManager: optionalAddress("OXIDE_SANDBOX_CERT_MANAGER"),
    nitroValidator: requiredNonZero(REQUIRED[13]),
    frozenNotesRefundVerifier: optionalAddress("OXIDE_SANDBOX_FROZEN_NOTES_REFUND_VERIFIER"),
    frozenDepositRefundVerifier: optionalAddress("OXIDE_SANDBOX_FROZEN_DEPOSIT_REFUND_VERIFIER"),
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

// Chainlink-shaped ETH/USD feed stub: 8 decimals, $3,000 fixed answer. SubsidyManager prices via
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

/**
 * Deploys the EntryPoint and relocates its runtime to the canonical address the account pins.
 * The EntryPoint's SenderCreator (which runs `initCode`, so every onboarding op that deploys its
 * own account) only accepts calls from the EntryPoint address baked into it at construction, so
 * that immutable is patched to the canonical address too — otherwise `handleOps` reverts with
 * `AA97 should call from EntryPoint`. Mirrors oxide's end-to-end harness.
 */
async function deployCanonicalEntryPoint(params: {
  walletClient: ReturnType<typeof createWalletClient>
  publicClient: ReturnType<typeof createPublicClient>
}): Promise<Address> {
  const deployed = await deployEntryPoint(params.walletClient, params.publicClient)
  const runtime = await params.publicClient.getCode({ address: deployed })
  if (!runtime) throw new Error(`EntryPoint deploy at ${deployed} produced no runtime code`)
  await params.publicClient.request({
    method: "anvil_setCode" as never,
    params: [DEFAULT_ENTRY_POINT, runtime] as never,
  })

  const senderCreator = (await params.publicClient.readContract({
    address: deployed,
    abi: EntryPointAbi,
    functionName: "senderCreator",
  } as never)) as Address
  const scRuntime = await params.publicClient.getCode({ address: senderCreator })
  if (!scRuntime)
    throw new Error(`EntryPoint ${deployed} has no SenderCreator code at ${senderCreator}`)
  const patched = scRuntime
    .split(deployed.slice(2).toLowerCase())
    .join(DEFAULT_ENTRY_POINT.slice(2).toLowerCase())
  if (patched === scRuntime) {
    throw new Error(
      `SenderCreator ${senderCreator} does not embed its EntryPoint ${deployed} — initCode ops ` +
        `would revert AA97 against the canonical ${DEFAULT_ENTRY_POINT}`,
    )
  }
  await params.publicClient.request({
    method: "anvil_setCode" as never,
    params: [senderCreator, patched] as never,
  })
  return DEFAULT_ENTRY_POINT as Address
}

async function ensureSandboxResolver(params: {
  l1RpcUrl: string
  registry: Address
  pool: Address
  depositFeeStore: Address
  resolverGatewayUrl: string
  /**
   * The registry is shared across bands (adopted). The existing resolver record is the v4 band's,
   * with a per-generation pool + gateway URL. Post-cutover the shared resolver should point at the
   * canonical (v5) pool, so re-point it in place instead of failing on the mismatch.
   */
  adoptingShared?: boolean
}): Promise<void> {
  const relayerKey = env("L1_PRIVATE_KEY", DEFAULT_RELAYER_KEY) as Hex
  const publicClient = createPublicClient({
    chain: foundry,
    transport: http(params.l1RpcUrl),
    ccipRead: false,
  })
  const account = privateKeyToAccount(relayerKey)
  const walletClient = createWalletClient({
    account,
    chain: foundry,
    transport: http(params.l1RpcUrl),
  })
  const l2Address = await resolverL2Address()
  const owners = (await publicClient.readContract({
    address: params.registry,
    abi: AccountRegistryAbi,
    functionName: "getResolvers",
  } as any)) as Address[]
  if (owners.some((owner) => sameAddress(owner, account.address))) {
    const existing = await readResolver(publicClient as any, params.registry, account.address)
    const matches =
      existing.url === params.resolverGatewayUrl &&
      sameAddress(existing.depositPool, params.pool) &&
      sameAddress(existing.depositFeeStore, params.depositFeeStore) &&
      existing.l2Address.toLowerCase() === l2Address.toLowerCase()
    if (!matches) {
      const staticFieldsMatch =
        existing.url === params.resolverGatewayUrl &&
        sameAddress(existing.depositPool, params.pool) &&
        sameAddress(existing.depositFeeStore, params.depositFeeStore)
      if (!staticFieldsMatch) {
        if (!params.adoptingShared) {
          throw new Error(
            `Sandbox resolver record for ${account.address} already exists but does not match the manifest ` +
              `(url=${existing.url}, pool=${existing.depositPool}, feeStore=${existing.depositFeeStore}). ` +
              "Restart the sandbox or use a fresh L1_PRIVATE_KEY before regenerating sandbox.json.",
          )
        }
        // Shared registry (adopt path): re-point the resolver at this band's pool + gateway URL.
        // The pool is the SIPA-derivation input; the URL must match the manifest or
        // selectManifestSipaResolver fails closed (pool/feeStore can match and still throw).
        if (!sameAddress(existing.depositPool, params.pool)) {
          console.log(
            `Re-pointing shared resolver depositPool ${existing.depositPool} -> ${params.pool}...`,
          )
          await updateResolverDepositPool(
            walletClient as any,
            publicClient as any,
            params.registry,
            params.pool,
          )
        }
        if (existing.url !== params.resolverGatewayUrl) {
          console.log(
            `Updating shared resolver gateway URL ${existing.url} -> ${params.resolverGatewayUrl}...`,
          )
          const hash = await walletClient.writeContract({
            address: params.registry,
            abi: AccountRegistryAbi,
            functionName: "updateResolverURL",
            args: [params.resolverGatewayUrl],
          } as any)
          await publicClient.waitForTransactionReceipt({ hash })
        }
      }
      if (existing.l2Address.toLowerCase() !== l2Address.toLowerCase()) {
        console.log(`Updating sandbox resolver L2 address ${existing.l2Address} -> ${l2Address}...`)
        await updateResolverL2Address(
          walletClient as any,
          publicClient as any,
          params.registry,
          l2Address,
        )
      }
    }
    console.log(`Sandbox resolver record already registered for ${account.address}.`)
    return
  }

  console.log(`Registering sandbox resolver record for ${account.address}...`)
  const resolverPrivateKey = env("OXIDE_RESOLVER_PRIVATE_KEY", DEFAULT_RESOLVER_PRIVATE_KEY) as Hex
  await resolverSignup(walletClient as any, publicClient as any, params.registry, {
    publicKey: secp256k1PublicKeyPoint(resolverPrivateKey),
    l2Address,
    url: params.resolverGatewayUrl,
    depositPool: params.pool,
    depositFeeStore: params.depositFeeStore,
  })
}

export async function createAztecDeploymentWallet(aztecNodeUrl: string): Promise<{
  node: ReturnType<typeof createAztecNodeClient>
  wallet: any
  from: any
  paymentMethod: Awaited<ReturnType<typeof getSponsoredFeePaymentMethod>>
}> {
  const node = createAztecNodeClient(aztecNodeUrl)
  const nodeInfo = await node.getNodeInfo()
  const wallet = await ObsidionWalletTestClass.create(node, {
    dataDirectory: `pxe-oxide-sandbox-${Date.now()}`,
    proverEnabled: nodeInfo.realProofs,
  })
  const accountsData = await getInitialTestAccountsData()
  const accounts = await Promise.all(
    accountsData.map(async (accountData) => {
      const manager = await wallet.createSchnorrAccount(
        accountData.secret,
        accountData.salt,
        accountData.signingKey,
        accountData.type,
      )
      const completeAddress = await manager.getCompleteAddress()
      return manager.getAccountContract().getAccount(completeAddress)
    }),
  )
  await wallet.setAccounts(accounts)
  await wallet.pxe.registerContractClass(SponsoredFPCContractArtifact)
  await wallet.pxe.registerContract(await getSponsoredFPCInstance())
  return {
    node,
    wallet,
    from: accounts[0],
    paymentMethod: await getSponsoredFeePaymentMethod(wallet.pxe),
  }
}

/**
 * Node-publish the canonical SponsoredFPC so services that resolve it via `node.getContract` find
 * it — the resolver-service's broadcaster builds an ephemeral PXE and fetches the FPC instance from
 * the node, exactly as it does for the SIPABroadcaster/l2Token this script already publishes.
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
 * Deploy the band-invariant L1 contracts (the alternative to adopting them from a v4 manifest).
 * Builds its own clients from the same relayer key the caller uses, so the deployer/owner match
 * and the viem client types are the proven inferred ones.
 */
async function deploySharedContracts(c: {
  l1RpcUrl: string
  relayerKey: Hex
  paymasterSignerKey: Hex
  bundlerKey: Hex
  domainOwnerKey: Hex
}): Promise<SharedAddresses> {
  console.log("Deploying L1 account/registry stack (shared)...")
  const publicClient = createPublicClient({ chain: foundry, transport: http(c.l1RpcUrl) })
  const deployer = privateKeyToAccount(c.relayerKey)
  const walletClient = createWalletClient({
    account: deployer,
    chain: foundry,
    transport: http(c.l1RpcUrl),
  })
  const extendedClient = createExtendedL1Client([c.l1RpcUrl], c.relayerKey, foundry)
  const owner = EthAddress.fromString(deployer.address)

  const entryPoint = await deployCanonicalEntryPoint({ walletClient, publicClient })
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
  const { accountRegistry: registry, sipaFactory } = await deployAccountRegistryAndSIPAFactory(
    walletClient,
    publicClient,
    verifier,
    privateKeyToAccount(c.domainOwnerKey).address,
  )
  const depositFeeStore = await deployDepositFeeStore(extendedClient)
  const tokenHash = await walletClient.deployContract({
    account: deployer,
    chain: foundry,
    abi: TestERC20Abi,
    bytecode: TestERC20Bytecode,
    args: ["DAI", "DAI", deployer.address],
  })
  const tokenReceipt = await publicClient.waitForTransactionReceipt({ hash: tokenHash })
  const token = tokenReceipt.contractAddress
  if (!token) throw new Error("TestERC20 deployment returned no contract address")
  const nitroValidator = await deployMockNitroValidator(extendedClient)
  return {
    token,
    registry,
    accountFactory,
    paymaster,
    sipaFactory,
    depositFeeStore: depositFeeStore.toString(),
    resolverProofVerifier: verifier,
    zkTranscriptLib,
    nitroValidator: nitroValidator.toString(),
  }
}

/**
 * The subset of DeployOxide.s.sol's address manifest (out/oxide-deploy-manifest.json) the sandbox
 * per-generation deploy reads back. Keys mirror `DeployOxide._writeManifest`; firstProverProofSubmitter
 * is serialized there too but the sandbox does not consume it.
 */
interface DeployOxideManifest {
  portal: string
  pool: string
  depositSubsidyManager: string
  frozenNotes: string
  frozenDeposit: string
  unprocessedDeposit: string
  operationExecutor: string
  fpcFunder: string
}

/** The per-generation L1 tuple, produced identically by the forge and the hand-rolled paths. */
interface PerGenerationL1 {
  portalContract: OxidePortalContract
  pool: string
  frozenNotesRefundVerifier: string
  frozenDepositRefundVerifier: string
  unprocessedDepositRefundVerifier: string
  subsidyManager: string
  withdrawalSubsidyManager: string
  operationExecutor: string
  fpcFunder: string
  /** Zero on sandbox: MockNitroValidator never reaches ICertManager (see the portal deploy notes). */
  certManager: string
}

/** Everything a per-generation path returns except the two the orchestrator adds in TS for both paths. */
type PerGenerationL1Core = Omit<PerGenerationL1, "withdrawalSubsidyManager" | "certManager">

type PerGenerationL1Inputs = {
  extendedClient: ExtendedViemWalletClient
  relayerKey: Hex
  l1RpcUrl: string
  deployer: Address
  owner: EthAddress
  token: string
  nitroValidator: string
  /** The oxide AccountRegistry the Pool binds as its sole SIPA issuer. */
  accountRegistry: string
  /** The Aztec registry the portal/funder resolve the rollup from. */
  registry: string
  rollupAddress: string
  rollupVersion: bigint
  priceFeed: EthAddress
}

function ensureForgeL1Built(): void {
  const outDir = resolve(L1_CONTRACTS_DIR, "out")
  const generated = resolve(L1_CONTRACTS_DIR, "src/generated/FrozenNotesRefundVerifier.sol")
  if (!existsSync(outDir) || !existsSync(generated)) {
    throw new Error(
      `Forge L1 project not built at ${L1_CONTRACTS_DIR} (missing out/ or generated verifiers). ` +
        "Run `node scripts/build-oxide-tee.mjs` first (the sandbox deploy runs it automatically).",
    )
  }
}

function readDeployOxideManifest(): DeployOxideManifest {
  const manifestPath = resolve(L1_CONTRACTS_DIR, DEPLOY_OXIDE_MANIFEST_REL)
  let parsed: Partial<DeployOxideManifest>
  try {
    parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as Partial<DeployOxideManifest>
  } catch (error) {
    throw new Error(
      `could not read DeployOxide manifest at ${manifestPath}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    )
  }
  const fields: (keyof DeployOxideManifest)[] = [
    "portal",
    "pool",
    "depositSubsidyManager",
    "frozenNotes",
    "frozenDeposit",
    "unprocessedDeposit",
    "operationExecutor",
    "fpcFunder",
  ]
  for (const field of fields) {
    const value = parsed[field]
    if (!value || !L1_ADDRESS.test(value)) {
      throw new Error(`DeployOxide manifest ${manifestPath} missing/invalid '${field}': ${value}`)
    }
  }
  return parsed as DeployOxideManifest
}

/**
 * Deploy the per-generation L1 tuple by broadcasting oxide's DeployOxide.s.sol against the sandbox
 * anvil, then read its address manifest. Passes the sandbox's mock validator + test token + mock price
 * feed as inputs, holds the FPC funding cut at zero (so the real FPCFunderTestnet the script always
 * deploys stays inert — never invoked, so its hardcoded Uniswap route is never touched — and deposits
 * arrive whole), and lifts the deposit caps to the sandbox values. The script deploys + registers the
 * portal and renounces pool ownership; it does NOT call `portal.initialize` (that binds the L2 token,
 * deployed later in TS), so the returned wrapper is left un-initialized for the caller.
 */
function deployPerGenerationL1ViaForge(i: PerGenerationL1Inputs): PerGenerationL1Core {
  ensureForgeL1Built()
  const forgeEnv: NodeJS.ProcessEnv = {
    ...process.env,
    L1_RPC_URL: i.l1RpcUrl,
    OXIDE_OWNER: i.deployer,
    OXIDE_TOKEN: i.token,
    OXIDE_CERT_MANAGER: ZERO_L1,
    OXIDE_NITRO_VALIDATOR: i.nitroValidator,
    OXIDE_PRICE_FEED: i.priceFeed.toString(),
    OXIDE_REGISTRY: i.registry,
    OXIDE_ROLLUP_VERSION: i.rollupVersion.toString(),
    OXIDE_ACCOUNT_REGISTRY: i.accountRegistry,
    OXIDE_FPC_BENEFICIARY: env("OXIDE_SANDBOX_FPC_BENEFICIARY", DEFAULT_SANDBOX_FPC_BENEFICIARY),
    OXIDE_FPC_FUNDING_CUT: "0",
    // Sandbox caps in raw 18-dp TestERC20 units (1 token/s refill, 500k global). DeployOxide's own
    // 50k default reverts realistic deposits (Caps__GlobalLimitSurpassed).
    OXIDE_RATE: CAPS_RATE.toString(),
    OXIDE_GLOBAL_LIMIT: CAPS_GLOBAL_LIMIT.toString(),
    OXIDE_MANIFEST_PATH: DEPLOY_OXIDE_MANIFEST_REL,
  }
  console.log("Deploying per-generation L1 via forge (DeployOxide.s.sol)...")
  // --sender pins msg.sender in the broadcast frame to the deployer so the script's owner-only
  // DepositSubsidyManager.setDepositConfig passes (owner defaults to msg.sender). `l1` is the
  // foundry.toml rpc alias that reads L1_RPC_URL from the env above.
  execFileSync(
    "forge",
    [
      "script",
      DEPLOY_OXIDE_FORGE_SCRIPT,
      "--rpc-url",
      "l1",
      "--broadcast",
      "--private-key",
      i.relayerKey,
      "--sender",
      i.deployer,
    ],
    { cwd: L1_CONTRACTS_DIR, env: forgeEnv, stdio: "inherit" },
  )
  const m = readDeployOxideManifest()
  return {
    portalContract: new OxidePortalContract(i.extendedClient, m.portal as Hex),
    pool: m.pool,
    frozenNotesRefundVerifier: m.frozenNotes,
    frozenDepositRefundVerifier: m.frozenDeposit,
    unprocessedDepositRefundVerifier: m.unprocessedDeposit,
    subsidyManager: m.depositSubsidyManager,
    operationExecutor: m.operationExecutor,
    fpcFunder: m.fpcFunder,
  }
}

/** The hand-rolled viem per-generation deploy (the default until the forge path is live-validated). */
async function deployPerGenerationL1HandRolled(i: PerGenerationL1Inputs): Promise<PerGenerationL1Core> {
  console.log("Deploying L1 token/portal/pool stack (per-generation)...")
  // The Pool binds the AccountRegistry immutably as the sole issuer of SIPAs it will admit deposits
  // from, so the shared set must already exist here (it does — adopted or deployed above).
  const pool = await deployPool(
    i.extendedClient,
    EthAddress.fromString(i.rollupAddress),
    i.owner,
    EthAddress.fromString(i.accountRegistry),
  )
  const frozenNotesRefundVerifier = await deployFrozenNotesRefundVerifier(i.extendedClient)
  const frozenDepositRefundVerifier = await deployFrozenDepositRefundVerifier(i.extendedClient)
  const unprocessedDepositRefundVerifier = await deployUnprocessedDepositRefundVerifier(
    i.extendedClient,
  )
  // MockNitroValidator ignores attestation content entirely and returns pre-configured pointers (set
  // at registration time) rather than parsing a real Nitro attestation — so registerTee never reaches
  // ICertManager and certManager stays unused/zero. nitroValidator is shared; the portal binds to it.
  const portalContract = await deployOxidePortal(i.extendedClient, {
    owner: i.owner,
    pool,
    // The portal skims a cut of deposits/withdrawals to an L1 FPCFunder that tops up the ClaimFPC.
    // Sandbox refuels the FPC directly, so the funder is an unused EOA and the cut stays zero --
    // deposited amounts arrive whole, matching what the sandbox suites assert.
    fpcFunder: EthAddress.fromString(ZERO_L1),
    fpcFundingCut: 0n,
    certManager: EthAddress.fromString(ZERO_L1),
    nitroValidator: EthAddress.fromString(i.nitroValidator),
    underlying: EthAddress.fromString(i.token),
    registry: EthAddress.fromString(i.registry),
    rollupVersion: i.rollupVersion,
    verifiers: {
      frozenNotes: frozenNotesRefundVerifier,
      frozenDeposit: frozenDepositRefundVerifier,
      unprocessedDeposit: unprocessedDepositRefundVerifier,
    },
    rate: CAPS_RATE,
    globalLimit: CAPS_GLOBAL_LIMIT,
  })
  await new PoolContract(i.extendedClient, pool).registerPortal(portalContract.address, {
    waitForReceipt: true,
  })
  // The Pool draws deposit and withdrawal subsidies from distinct manager contracts; both stay
  // unfunded on sandbox (the relayer runs --allow-unprofitable and eats the gas itself).
  const subsidyManager = await deployDepositSubsidyManager(
    i.extendedClient,
    i.owner,
    portalContract.address,
    i.priceFeed,
  )
  // Stateless; the relayer submits sweeps/finalizations through it and hard-requires its manifest
  // entry at boot.
  const operationExecutor = await deployOperationExecutor(i.extendedClient)
  return {
    portalContract,
    pool: pool.toString(),
    frozenNotesRefundVerifier: frozenNotesRefundVerifier.toString(),
    frozenDepositRefundVerifier: frozenDepositRefundVerifier.toString(),
    unprocessedDepositRefundVerifier: unprocessedDepositRefundVerifier.toString(),
    subsidyManager: subsidyManager.toString(),
    operationExecutor: operationExecutor.toString(),
    fpcFunder: ZERO_L1,
  }
}

/**
 * Deploy the per-generation L1 tuple via forge (opt-in, see forgeL1Enabled) or the hand-rolled viem
 * path (default). The withdrawal subsidy manager is a TS deploy for both paths — DeployOxide.s.sol
 * deploys it in a separate script the sandbox does not run.
 */
async function deployPerGenerationL1(
  i: PerGenerationL1Inputs & { useForge: boolean },
): Promise<PerGenerationL1> {
  const core = i.useForge
    ? deployPerGenerationL1ViaForge(i)
    : await deployPerGenerationL1HandRolled(i)
  const withdrawalSubsidyManager = await deployWithdrawalSubsidyManager(
    i.extendedClient,
    i.owner,
    core.portalContract.address,
    i.priceFeed,
  )
  return { ...core, withdrawalSubsidyManager: withdrawalSubsidyManager.toString(), certManager: ZERO_L1 }
}

async function deployLocalOxideSandbox(params: {
  l1RpcUrl: string
  aztecNodeUrl: string
  /** Adopt these shared L1 contracts (from a v4 band manifest) instead of deploying them. */
  adoptShared?: SharedAddresses
}): Promise<OxideSandboxOutputs> {
  console.log("No complete OXIDE_SANDBOX_* output set found; deploying local oxide sandbox stack.")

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

  const publicClient = createPublicClient({ chain: foundry, transport: http(params.l1RpcUrl) })
  const deployer = privateKeyToAccount(relayerKey)
  const walletClient = createWalletClient({
    account: deployer,
    chain: foundry,
    transport: http(params.l1RpcUrl),
  })
  const extendedClient = createExtendedL1Client([params.l1RpcUrl], relayerKey, foundry)
  const node = createAztecNodeClient(params.aztecNodeUrl)

  const [chainId, nodeInfo] = await Promise.all([publicClient.getChainId(), node.getNodeInfo()])
  if (chainId !== 31337) {
    throw new Error(`Expected local L1 chainId 31337 at ${params.l1RpcUrl}, got ${chainId}`)
  }
  const l1 = nodeInfo.l1ContractAddresses
  const owner = EthAddress.fromString(deployer.address)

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
  ).filter((name): name is string => name !== null)
  if (missingContracts.length > 0) {
    throw new Error(
      `Aztec node at ${params.aztecNodeUrl} reports L1 contracts (${missingContracts.join(
        ", ",
      )}) with no code ` +
        `at ${params.l1RpcUrl} — the node is watching a different L1. Start Aztec with ` +
        `'aztec start --local-network --l1-rpc-urls ${params.l1RpcUrl}' pointed at the same Anvil this script targets.`,
    )
  }

  // Shared L1 contracts: adopt the v4 band's set (both bands then share one token/registry/
  // factory set — the migration reclaim needs the exited token to be the v5 portal's underlying),
  // or deploy fresh when running a standalone band.
  const shared =
    params.adoptShared ??
    (await deploySharedContracts({
      l1RpcUrl: params.l1RpcUrl,
      relayerKey,
      paymasterSignerKey,
      bundlerKey,
      domainOwnerKey,
    }))
  if (params.adoptShared) {
    console.log(`Adopting shared L1 contracts (token ${shared.token}, registry ${shared.registry})`)
  }
  const token = shared.token

  // Per-generation L1 (pool, portal, refund verifiers, subsidy managers, operation executor, fpc
  // funder). The price feed is deployed here because both the forge and hand-rolled paths consume it
  // (forge as OXIDE_PRICE_FEED; TS for the deposit/withdrawal subsidy managers).
  const priceFeed = await deployMockPriceFeed(extendedClient)
  const l1Gen = await deployPerGenerationL1({
    useForge: forgeL1Enabled(),
    extendedClient,
    relayerKey,
    l1RpcUrl: params.l1RpcUrl,
    deployer: deployer.address,
    owner,
    token,
    nitroValidator: shared.nitroValidator,
    accountRegistry: shared.registry,
    registry: l1.registryAddress.toString(),
    rollupAddress: l1.rollupAddress.toString(),
    rollupVersion: BigInt(nodeInfo.rollupVersion),
    priceFeed,
  })
  const portalContract = l1Gen.portalContract

  console.log("Deploying L2 AssertedToken and SIPABroadcaster...")
  const {
    node: deployNode,
    wallet,
    from,
    paymentMethod,
  } = await createAztecDeploymentWallet(params.aztecNodeUrl)
  await ensureSponsoredFpcPublished({ node: deployNode, wallet, from, paymentMethod })
  const assertedTokenArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.assertedToken)
  // Mirror the L1 token's decimals (TestERC20 is 18-dp) so L1/L2 units stay aligned.
  const l1TokenDecimals = Number(
    await publicClient.readContract({
      address: token,
      abi: TestERC20Abi,
      functionName: "decimals",
    }),
  )
  const { contract: l2Token } = await AssertedTokenContract.deploy(
    wallet,
    assertedTokenArtifact,
    AztecEthAddress.fromString(portalContract.address.toString()),
    "DAI",
    "DAI",
    l1TokenDecimals,
  ).send({ from: from.getAddress(), fee: { paymentMethod } })
  await portalContract.initialize(l2Token.address.toField(), { waitForReceipt: true })
  const { contract: l2SipaBroadcaster } = await SIPABroadcasterContract.deploy(wallet).send({
    from: from.getAddress(),
    fee: { paymentMethod },
  })

  await wallet.stop()

  return {
    token: shared.token,
    registry: shared.registry,
    accountFactory: shared.accountFactory,
    paymaster: shared.paymaster,
    sipaFactory: shared.sipaFactory,
    depositFeeStore: shared.depositFeeStore,
    resolverProofVerifier: shared.resolverProofVerifier,
    zkTranscriptLib: shared.zkTranscriptLib,
    certManager: l1Gen.certManager,
    nitroValidator: shared.nitroValidator,
    frozenNotesRefundVerifier: l1Gen.frozenNotesRefundVerifier,
    frozenDepositRefundVerifier: l1Gen.frozenDepositRefundVerifier,
    unprocessedDepositRefundVerifier: l1Gen.unprocessedDepositRefundVerifier,
    portal: portalContract.address.toString(),
    pool: l1Gen.pool,
    subsidyManager: l1Gen.subsidyManager,
    withdrawalSubsidyManager: l1Gen.withdrawalSubsidyManager,
    operationExecutor: l1Gen.operationExecutor,
    // Relayer manifest requires fpcFunder. Hand-rolled path uses a zero funder; the forge path binds
    // a real (inert, zero-cut) FPCFunderTestnet.
    fpcFunder: l1Gen.fpcFunder,
    l2Token: l2Token.address.toString(),
    l2SipaBroadcaster: l2SipaBroadcaster.address.toString(),
    rollupVersion: String(nodeInfo.rollupVersion),
  }
}

/** Load a manifest JSON from an http(s) URL or a local file path (adopt-shared source). */
async function loadManifestJson(urlOrPath: string): Promise<unknown> {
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

function atomicWrite(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, content)
    renameSync(tmp, path)
  } catch (error) {
    rmSync(tmp, { force: true })
    throw error
  }
}

function mergeRegistryFallback(params: {
  registryPath: string
  network: string
  contractVersion: string
  token: string
  portal: string
  l2Token: string
}): void {
  let registry: Record<string, any> = {}
  if (existsSync(params.registryPath)) {
    registry = JSON.parse(readFileSync(params.registryPath, "utf8"))
  }
  // Versioned so v4/v5 L1 addresses coexist: registry[contractVersion].l1Addresses[network].
  const versionBlock = (registry[params.contractVersion] = registry[params.contractVersion] || {})
  versionBlock.l1Addresses = versionBlock.l1Addresses || {}
  versionBlock.l1Addresses[params.network] = {
    ...(versionBlock.l1Addresses[params.network] || {}),
    token: params.token,
    portal: params.portal,
  }
  registry[params.contractVersion] = registry[params.contractVersion] || {}
  registry[params.contractVersion].assertedToken = registry[params.contractVersion]
    .assertedToken || {
    address: { testnet: "", mainnet: "", sandbox: "" },
  }
  registry[params.contractVersion].assertedToken.address = {
    ...(registry[params.contractVersion].assertedToken.address || {}),
    [params.network]: params.l2Token,
  }
  atomicWrite(params.registryPath, `${JSON.stringify(registry, null, 2)}\n`)
}

function envFile(entries: Record<string, string | undefined>): string {
  return (
    Object.entries(entries)
      .filter((entry): entry is [string, string] => Boolean(entry[1]))
      .map(([key, value]) => `${key}=${value}`)
      .join("\n") + "\n"
  )
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      manifestPath: { type: "string", default: DEFAULT_MANIFEST_PATH },
      registryPath: { type: "string", default: DEFAULT_REGISTRY_PATH },
      version: { type: "string", default: DEFAULT_VERSION },
      hostUrl: { type: "string" },
      writeEnv: { type: "boolean", default: true },
      patchRegistry: { type: "boolean", default: true },
      help: { type: "boolean", short: "h", default: false },
    },
  })

  if (values.help) {
    console.log(`Usage:
  pnpm oxide:sandbox:deploy --manifestPath address-registry/sandbox.json

This command deploys/configures the local oxide sandbox stack and writes the schema-v2
sandbox manifest. If every OXIDE_SANDBOX_* output env var is already set, it skips
deployment and only writes config from those supplied addresses.`)
    return
  }

  const hostUrl = String(values.hostUrl || env("OXIDE_SANDBOX_HOST_URL", "http://localhost"))
  // Per-generation port band (dual-rollup harness): the frozen/non-canonical stack deploys with
  // PORT_OFFSET=100 so its services coexist with the canonical stack on base ports. Every port
  // stamped into the manifest and the generated .env.sandbox files must ride the same offset —
  // must match GENERATIONS[<gen>].services (@obsidion/core) and the launcher's computed ports.
  const portOffset = Number(env("PORT_OFFSET", "0"))
  const port = (base: number) => String(base + portOffset)
  const version = String(values.version)
  const l1RpcUrl = env("L1_RPC_URL", DEFAULT_L1_RPC_URL)
  const aztecNodeUrl = env("AZTEC_NODE_URL", DEFAULT_AZTEC_NODE_URL)
  const chainId = env("OXIDE_SANDBOX_CHAIN_ID", DEFAULT_CHAIN_ID)
  const manifestPath = resolve(String(values.manifestPath))
  const registryPath = resolve(String(values.registryPath))
  // Partial adoption: point the v5 band at the v4 band's manifest to reuse its shared L1
  // contracts (token/registry/factories) and deploy only the per-generation set. Both bands then
  // share one token, so the migration's exited v4 token IS the v5 portal's underlying.
  const adoptSharedFrom = env("OXIDE_SANDBOX_ADOPT_SHARED_FROM")
  const adoptShared = adoptSharedFrom
    ? extractSharedAddresses(await loadManifestJson(adoptSharedFrom))
    : undefined
  const outputs = allRequiredEnvPresent()
    ? envOutputs()
    : await deployLocalOxideSandbox({ l1RpcUrl, aztecNodeUrl, adoptShared })
  const resolverGatewayUrl = requireHttpUrl(
    "OXIDE_SANDBOX_RESOLVER_GATEWAY_URL",
    `${hostUrl}:${port(5070)}/{sender}/{data}.json`,
  )
  const enclaveUrl = requireHttpUrl("OXIDE_SANDBOX_ENCLAVE_URL", `${hostUrl}:${port(5071)}/rpc`)

  await ensureSandboxResolver({
    l1RpcUrl,
    registry: outputs.registry as Address,
    pool: outputs.pool as Address,
    depositFeeStore: outputs.depositFeeStore as Address,
    resolverGatewayUrl,
    adoptingShared: Boolean(adoptShared),
  })
  await ensureResolverL2AccountDeployed(aztecNodeUrl)

  // Single source of truth for the TEE PCR0: the mock enclave (env, U11) and the registration
  // script (manifest, read at registration time) must agree on the exact same hex value.
  const pcr0Hex = env("OXIDE_SANDBOX_PCR0", `0x${LOCAL_DEV_PCR0.toString("hex")}`)

  // Annotated against the relayer's per-version shape: a dropped required field (e.g. fpcFunder)
  // fails to compile here rather than crashing the relayer at boot.
  const current: SandboxManifestVersionCurrent = {
    version,
    gitSha: env("OXIDE_SANDBOX_GIT_SHA", "local"),
    timestamp: new Date().toISOString(),
    portal: outputs.portal,
    pool: outputs.pool,
    depositSubsidyManager: outputs.subsidyManager,
    withdrawalSubsidyManager: outputs.withdrawalSubsidyManager,
    operationExecutor: outputs.operationExecutor,
    fpcFunder: outputs.fpcFunder,
    l2Token: outputs.l2Token,
    l2SipaBroadcaster: outputs.l2SipaBroadcaster,
    enclaveUrl,
    pcr0: pcr0Hex,
    rollupVersion: outputs.rollupVersion,
    frozenNotesRefundVerifier: outputs.frozenNotesRefundVerifier,
    frozenDepositRefundVerifier: outputs.frozenDepositRefundVerifier,
    unprocessedDepositRefundVerifier: outputs.unprocessedDepositRefundVerifier,
    frozenNotesRefundVkSha256: env("OXIDE_SANDBOX_FROZEN_NOTES_REFUND_VK_SHA256"),
    frozenDepositRefundVkSha256: env("OXIDE_SANDBOX_FROZEN_DEPOSIT_REFUND_VK_SHA256"),
    unprocessedDepositRefundVkSha256: env("OXIDE_SANDBOX_UNPROCESSED_DEPOSIT_REFUND_VK_SHA256"),
  }

  const manifest = {
    schemaVersion: "3",
    shared: {
      chainId,
      accountRegistry: outputs.registry,
      paymaster: outputs.paymaster,
      accountFactory: outputs.accountFactory,
      resolverProofVerifier: outputs.resolverProofVerifier,
      depositFeeStore: outputs.depositFeeStore,
      entryPoint: env("OXIDE_SANDBOX_ENTRY_POINT", DEFAULT_ENTRY_POINT),
      sipaFactory: outputs.sipaFactory,
      zkTranscriptLib: outputs.zkTranscriptLib || "0x0000000000000000000000000000000000000000",
      token: outputs.token,
      certManager: outputs.certManager || "0x0000000000000000000000000000000000000000",
      nitroValidator: outputs.nitroValidator || "0x0000000000000000000000000000000000000000",
      ensDomain: env("OXIDE_SANDBOX_ENS_DOMAIN", "sandbox.oxide"),
      ensNode: env("OXIDE_SANDBOX_ENS_NODE"),
      resolverGatewayUrl,
      accountServiceUrl: env("OXIDE_SANDBOX_ACCOUNT_SERVICE_URL", `${hostUrl}:${port(5060)}`),
    },
    versions: {
      [version]: {
        current,
        history: [],
      },
    },
  }

  extractOxideEnvTuple(manifest, version)
  atomicWrite(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)

  if (values.patchRegistry) {
    mergeRegistryFallback({
      registryPath,
      network: "sandbox",
      contractVersion: CONTRACT_SERVICE_VERSION,
      token: outputs.token,
      portal: outputs.portal,
      l2Token: outputs.l2Token,
    })
  }

  if (values.writeEnv) {
    atomicWrite(
      resolve("account-service/.env.sandbox"),
      envFile({
        ENABLED_SERVICES: "domain,paymaster,bundler",
        IS_TEST_MODE: "true",
        PORT: port(5060),
        OXIDE_ACCOUNT_CHAIN_ID: chainId,
        OXIDE_ACCOUNT_L1_RPC_URL: l1RpcUrl,
        OXIDE_ACCOUNT_REGISTRY: outputs.registry,
        OXIDE_ACCOUNT_FACTORY: outputs.accountFactory,
        OXIDE_ACCOUNT_PAYMASTER: outputs.paymaster,
        OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY: env(
          "OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY",
          DEFAULT_DOMAIN_OWNER_KEY,
        ),
        OXIDE_ACCOUNT_PAYMASTER_SIGNER_PRIVATE_KEY: env(
          "OXIDE_ACCOUNT_PAYMASTER_SIGNER_PRIVATE_KEY",
          DEFAULT_PAYMASTER_SIGNER_KEY,
        ),
        OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY: env(
          "OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY",
          DEFAULT_BUNDLER_KEY,
        ),
      }),
    )
    atomicWrite(
      resolve("oxide-relayer/.env.sandbox"),
      envFile({
        NETWORK: "sandbox",
        AZTEC_NODE_URL: aztecNodeUrl,
        L1_RPC_URL: l1RpcUrl,
        OXIDE_ENV_REGISTRY_URL: `${hostUrl}:${port(8082)}/oxide/sandbox.json`,
        OXIDE_VERSION: version,
        // Sandbox baseline is deposits-only (no enclave yet); run.sh passes --modes explicitly and
        // reads the subsidy-manager live from this same manifest (as --deposit-subsidy-manager, plus
        // --withdrawal-subsidy-manager in withdrawals mode) — this value just documents the default.
        OXIDE_RELAYER_MODES: "deposits",
        OXIDE_RELAYER_ALLOW_UNPROFITABLE: "true",
        L1_PRIVATE_KEY: env("L1_PRIVATE_KEY", DEFAULT_RELAYER_KEY),
      }),
    )
    const sponsoredFpcAddress = (await getSponsoredFPCInstance()).address.toString()
    atomicWrite(
      resolve("resolver-service/.env.sandbox"),
      envFile({
        OXIDE_RESOLVER_AZTEC_NODE_URL: aztecNodeUrl,
        OXIDE_RESOLVER_L1_RPC_URL: l1RpcUrl,
        OXIDE_RESOLVER_ACCOUNT_REGISTRY_ADDRESS: outputs.registry,
        OXIDE_RESOLVER_SIPA_BROADCASTER_ADDRESS: outputs.l2SipaBroadcaster,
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
        // Deployment-scoped: the watcher persists an L1 scan cursor here, and a fresh chain's tip
        // sits behind the old deployment's cursor — the watcher then refuses to scan ("chain tip N
        // is over 64 blocks behind the scan cursor M"). Roll the dir with the deployment.
        OXIDE_RESOLVER_DATA_DIR: `data/sandbox-resolver.${outputs.l2Token
          .slice(2, 10)
          .toLowerCase()}`,
        // Must be the same keypair registered as this resolver's stealthPublicKey (see
        // ensureSandboxResolver) — the gateway proves with this key, and Registry.resolveWithProof
        // binds the proof's resolver pubkey to the on-chain record.
        OXIDE_RESOLVER_PRIVATE_KEY: env("OXIDE_RESOLVER_PRIVATE_KEY", DEFAULT_RESOLVER_PRIVATE_KEY),
        OXIDE_RESOLVER_SPONSORED_FPC_ADDRESS: sponsoredFpcAddress,
        OXIDE_RESOLVER_DEPOSIT_TOKENS: outputs.token,
      }),
    )
    atomicWrite(
      resolve("mock-oxide-tee/.env.sandbox"),
      envFile({
        PORTAL_ADDRESS: outputs.portal,
        L1_CHAIN_ID: chainId,
        L2_TOKEN_ADDRESS: outputs.l2Token,
        ROLLUP_VERSION: outputs.rollupVersion,
        OXIDE_TEE_LISTEN_PORT: port(5001),
        OXIDE_PROXY_HTTP_PORT: port(5071),
        OXIDE_PROXY_TCP_PORT: port(5001),
        // Same value as the manifest's `pcr0` (see pcr0Hex above) — the mock enclave's attestation
        // provider and the registration script must agree on the exact same 48-byte PCR0.
        OXIDE_LOCAL_DEV_PCR0_HEX: pcr0Hex,
      }),
    )
  }

  console.log(`Wrote oxide sandbox manifest: ${manifestPath}`)
  console.log(`Manifest URL: ${hostUrl}:${port(8082)}/oxide/sandbox.json`)
  console.log(`Mobile env: EXPO_PUBLIC_NETWORK=sandbox EXPO_PUBLIC_OXIDE_ENV=local`)
}

// Run only when executed directly (`tsx scripts/deploySandboxOxide.ts`), not when imported for its
// exported helpers (e.g. the standalone SponsoredFPC publish script), so importing never redeploys.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack || error.message : error)
    process.exit(1)
  })
}
