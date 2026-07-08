import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "fs"
import { dirname, resolve } from "path"
import { parseArgs } from "util"
import { getSchnorrAccountContractAddress } from "@aztec/accounts/schnorr"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { EthAddress as AztecEthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { EthAddress } from "@aztec/foundation/eth-address"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { CONTRACT_SERVICE_VERSION, DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"
import { AssertedTokenContract, getHardcodedArtifact } from "@obsidion/contracts"
import { getSponsoredFPCInstance, getSponsoredFeePaymentMethod } from "@obsidion/sdk"
import { ObsidionWalletTest as ObsidionWalletTestClass } from "@obsidion/sdk/test"
import {
  OxideTestERC20Abi,
  OxideTestERC20Bytecode,
  PoolContract,
  RegistryAbi,
  deployDepositFeeStore,
  deployEntryPoint,
  deployFrozenDepositRefundVerifier,
  deployFrozenNotesRefundVerifier,
  deployNitroValidator,
  deployOxideAccountFactory,
  deployOxidePaymaster,
  deployOxidePortal,
  deployPool,
  deployRegistryAndSIPAFactory,
  deployResolverVerifierAndZkTranscriptLib,
  deploySubsidyManager,
  deployUnprocessedDepositRefundVerifier,
  fundPaymaster,
  readResolver,
  resolverSignup,
  updateResolverL2Address,
} from "@oxide/l1-contracts"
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

const L1_ADDRESS = /^0x[0-9a-fA-F]{40}$/
const L2_ADDRESS = /^0x[0-9a-fA-F]{64}$/

const DEFAULT_MANIFEST_PATH = "address-registry/sandbox.json"
const DEFAULT_REGISTRY_PATH = "address-registry/deployed-contracts.json"
const DEFAULT_VERSION = "v4"
const DEFAULT_L1_RPC_URL = "http://localhost:8555"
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
const DEFAULT_RESOLVER_STEALTH_PUBLIC_KEY = {
  x: 0x88e2ddeb04657dbd0edadf9c1f98da3b3895faa1f00527934dd35d17542ffe9bn,
  y: 0x1e7640d7737e24e36d208effb77e86affe670a9a497aa7fb52bf4e687a17fff4n,
}
const ZERO_L1 = "0x0000000000000000000000000000000000000000"
const ONE_ETH = 10n ** 18n
const CAPS_RATE = ONE_ETH
const CAPS_GLOBAL_LIMIT = 500_000n * ONE_ETH

type RequiredSpec = {
  env: string
  field: string
  pattern: RegExp
}

const REQUIRED: RequiredSpec[] = [
  { env: "OXIDE_SANDBOX_TOKEN", field: "shared.token", pattern: L1_ADDRESS },
  { env: "OXIDE_SANDBOX_REGISTRY", field: "shared.registry", pattern: L1_ADDRESS },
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
  { env: "OXIDE_SANDBOX_SUBSIDY_MANAGER", field: "current.subsidyManager", pattern: L1_ADDRESS },
  { env: "OXIDE_SANDBOX_L2_TOKEN", field: "current.l2Token", pattern: L2_ADDRESS },
  {
    env: "OXIDE_SANDBOX_L2_SIPA_BROADCASTER",
    field: "current.l2SipaBroadcaster",
    pattern: L2_ADDRESS,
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
  l2Token: string
  l2SipaBroadcaster: string
  rollupVersion: string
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

async function resolverL2Address(): Promise<Hex> {
  const secret = env("OXIDE_RESOLVER_L2_ACCOUNT_SECRET", DEFAULT_RESOLVER_L2_ACCOUNT_SECRET)
  const salt = env("OXIDE_RESOLVER_L2_ACCOUNT_SALT", DEFAULT_RESOLVER_L2_ACCOUNT_SALT)
  if (!L2_ADDRESS.test(secret) || !L2_ADDRESS.test(salt)) {
    throw new Error(
      "OXIDE_RESOLVER_L2_ACCOUNT_SECRET and OXIDE_RESOLVER_L2_ACCOUNT_SALT must be 32-byte hex",
    )
  }
  return (
    await getSchnorrAccountContractAddress(Fr.fromString(secret), Fr.fromString(salt))
  ).toString() as Hex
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
    l2Token: required(REQUIRED[10]),
    l2SipaBroadcaster: required(REQUIRED[11]),
    zkTranscriptLib: optionalAddress("OXIDE_SANDBOX_ZK_TRANSCRIPT_LIB"),
    certManager: optionalAddress("OXIDE_SANDBOX_CERT_MANAGER"),
    nitroValidator: optionalAddress("OXIDE_SANDBOX_NITRO_VALIDATOR"),
    frozenNotesRefundVerifier: optionalAddress("OXIDE_SANDBOX_FROZEN_NOTES_REFUND_VERIFIER"),
    frozenDepositRefundVerifier: optionalAddress("OXIDE_SANDBOX_FROZEN_DEPOSIT_REFUND_VERIFIER"),
    unprocessedDepositRefundVerifier: optionalAddress(
      "OXIDE_SANDBOX_UNPROCESSED_DEPOSIT_REFUND_VERIFIER",
    ),
    rollupVersion: env("OXIDE_SANDBOX_ROLLUP_VERSION", "1"),
  }
}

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
  return DEFAULT_ENTRY_POINT as Address
}

async function ensureSandboxResolver(params: {
  l1RpcUrl: string
  registry: Address
  pool: Address
  depositFeeStore: Address
  resolverGatewayUrl: string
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
    abi: RegistryAbi,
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
        throw new Error(
          `Sandbox resolver record for ${account.address} already exists but does not match the manifest ` +
            `(url=${existing.url}, pool=${existing.depositPool}, feeStore=${existing.depositFeeStore}). ` +
            "Restart the sandbox or use a fresh L1_PRIVATE_KEY before regenerating sandbox.json.",
        )
      }
      console.log(`Updating sandbox resolver L2 address ${existing.l2Address} -> ${l2Address}...`)
      await updateResolverL2Address(
        walletClient as any,
        publicClient as any,
        params.registry,
        l2Address,
      )
    }
    console.log(`Sandbox resolver record already registered for ${account.address}.`)
    return
  }

  console.log(`Registering sandbox resolver record for ${account.address}...`)
  await resolverSignup(walletClient as any, publicClient as any, params.registry, {
    stealthPublicKey: DEFAULT_RESOLVER_STEALTH_PUBLIC_KEY,
    l2Address,
    url: params.resolverGatewayUrl,
    depositPool: params.pool,
    depositFeeStore: params.depositFeeStore,
  })
}

async function createAztecDeploymentWallet(aztecNodeUrl: string): Promise<{
  wallet: any
  from: any
  paymentMethod: Awaited<ReturnType<typeof getSponsoredFeePaymentMethod>>
}> {
  const node = createAztecNodeClient(aztecNodeUrl)
  const wallet = await ObsidionWalletTestClass.create(node, {
    dataDirectory: `pxe-oxide-sandbox-${Date.now()}`,
  })
  const accountsData = await getInitialTestAccountsData()
  const accounts = await Promise.all(
    accountsData.map(async (accountData) => {
      const manager = await wallet.createSchnorrAccount(
        accountData.secret,
        accountData.salt,
        accountData.signingKey,
      )
      const completeAddress = await manager.getCompleteAddress()
      return manager.getAccountContract().getAccount(completeAddress)
    }),
  )
  await wallet.setAccounts(accounts)
  await wallet.pxe.registerContract({
    instance: await getSponsoredFPCInstance(),
    artifact: SponsoredFPCContractArtifact,
  })
  return {
    wallet,
    from: accounts[0],
    paymentMethod: await getSponsoredFeePaymentMethod(wallet.pxe),
  }
}

async function deployLocalOxideSandbox(params: {
  l1RpcUrl: string
  aztecNodeUrl: string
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

  console.log("Deploying L1 account/registry stack...")
  const entryPoint = await deployCanonicalEntryPoint({ walletClient, publicClient })
  const accountFactory = await deployOxideAccountFactory(walletClient, publicClient)
  const paymaster = await deployOxidePaymaster(
    walletClient,
    publicClient,
    entryPoint,
    privateKeyToAccount(paymasterSignerKey).address,
    privateKeyToAccount(bundlerKey).address,
  )
  await fundPaymaster(walletClient, publicClient, paymaster, parseEther("1"))
  const { verifier, zkTranscriptLib } = await deployResolverVerifierAndZkTranscriptLib(
    walletClient,
    publicClient,
  )
  const { registry, sipaFactory } = await deployRegistryAndSIPAFactory(
    walletClient,
    publicClient,
    verifier,
    privateKeyToAccount(domainOwnerKey).address,
  )
  const depositFeeStore = await deployDepositFeeStore(extendedClient, owner)

  console.log("Deploying L1 token/portal/pool stack...")
  const tokenHash = await walletClient.deployContract({
    account: deployer,
    chain: foundry,
    abi: OxideTestERC20Abi,
    bytecode: OxideTestERC20Bytecode,
    args: ["USD Coin", "USDC", deployer.address],
  })
  const tokenReceipt = await publicClient.waitForTransactionReceipt({ hash: tokenHash })
  const token = tokenReceipt.contractAddress
  if (!token) throw new Error("OxideTestERC20 deployment returned no contract address")

  const pool = await deployPool(
    extendedClient,
    EthAddress.fromString(l1.rollupAddress.toString()),
    owner,
  )
  const frozenNotesRefundVerifier = await deployFrozenNotesRefundVerifier(extendedClient)
  const frozenDepositRefundVerifier = await deployFrozenDepositRefundVerifier(extendedClient)
  const unprocessedDepositRefundVerifier = await deployUnprocessedDepositRefundVerifier(
    extendedClient,
  )
  const certManager = EthAddress.fromString(ZERO_L1)
  const nitroValidator = await deployNitroValidator(extendedClient, certManager)
  const portalContract = await deployOxidePortal(extendedClient, {
    owner,
    pool,
    certManager,
    nitroValidator,
    underlying: EthAddress.fromString(token),
    aztec: {
      inbox: EthAddress.fromString(l1.inboxAddress.toString()),
      outbox: EthAddress.fromString(l1.outboxAddress.toString()),
      rollup: EthAddress.fromString(l1.rollupAddress.toString()),
      registry: EthAddress.fromString(l1.registryAddress.toString()),
      frozenNotesRefundVerifier,
      frozenDepositRefundVerifier,
      unprocessedDepositRefundVerifier,
      rollupVersion: BigInt(nodeInfo.rollupVersion),
    },
    rate: CAPS_RATE,
    globalLimit: CAPS_GLOBAL_LIMIT,
  })
  await new PoolContract(extendedClient, pool).registerPortal(portalContract.address, {
    waitForReceipt: true,
  })
  const subsidyManager = await deploySubsidyManager(extendedClient, owner, portalContract.address)

  console.log("Deploying L2 AssertedToken and SIPABroadcaster...")
  const { wallet, from, paymentMethod } = await createAztecDeploymentWallet(params.aztecNodeUrl)
  const assertedTokenArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.assertedToken)
  const { contract: l2Token } = await AssertedTokenContract.deploy(
    wallet,
    assertedTokenArtifact,
    AztecEthAddress.fromString(portalContract.address.toString()),
    "USD Coin",
    "USDC",
    6,
  ).send({ from: from.getAddress(), fee: { paymentMethod } })
  await portalContract.initialize(l2Token.address.toField(), { waitForReceipt: true })
  const { contract: l2SipaBroadcaster } = await SIPABroadcasterContract.deploy(wallet).send({
    from: from.getAddress(),
    fee: { paymentMethod },
  })
  await wallet.stop()

  return {
    token,
    registry,
    accountFactory,
    paymaster,
    sipaFactory,
    depositFeeStore: depositFeeStore.toString(),
    resolverProofVerifier: verifier,
    zkTranscriptLib,
    certManager: certManager.toString(),
    nitroValidator: nitroValidator.toString(),
    frozenNotesRefundVerifier: frozenNotesRefundVerifier.toString(),
    frozenDepositRefundVerifier: frozenDepositRefundVerifier.toString(),
    unprocessedDepositRefundVerifier: unprocessedDepositRefundVerifier.toString(),
    portal: portalContract.address.toString(),
    pool: pool.toString(),
    subsidyManager: subsidyManager.toString(),
    l2Token: l2Token.address.toString(),
    l2SipaBroadcaster: l2SipaBroadcaster.address.toString(),
    rollupVersion: String(nodeInfo.rollupVersion),
  }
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
  registry.l1Addresses = registry.l1Addresses || {}
  registry.l1Addresses[params.network] = {
    ...(registry.l1Addresses[params.network] || {}),
    token: params.token,
    portal: params.portal,
  }
  registry[params.contractVersion] = registry[params.contractVersion] || {}
  registry[params.contractVersion].assertedToken = registry[params.contractVersion]
    .assertedToken || {
    address: { testnet: "", mainnet: "", sandbox: "" },
    artifactHash: "",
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
  const version = String(values.version)
  const l1RpcUrl = env("L1_RPC_URL", DEFAULT_L1_RPC_URL)
  const aztecNodeUrl = env("AZTEC_NODE_URL", DEFAULT_AZTEC_NODE_URL)
  const chainId = env("OXIDE_SANDBOX_CHAIN_ID", DEFAULT_CHAIN_ID)
  const manifestPath = resolve(String(values.manifestPath))
  const registryPath = resolve(String(values.registryPath))
  const outputs = allRequiredEnvPresent()
    ? envOutputs()
    : await deployLocalOxideSandbox({ l1RpcUrl, aztecNodeUrl })
  const resolverGatewayUrl = requireHttpUrl(
    "OXIDE_SANDBOX_RESOLVER_GATEWAY_URL",
    `${hostUrl}:5070/{sender}/{data}.json`,
  )
  const enclaveUrl = requireHttpUrl("OXIDE_SANDBOX_ENCLAVE_URL", `${hostUrl}:5071/rpc`)

  await ensureSandboxResolver({
    l1RpcUrl,
    registry: outputs.registry as Address,
    pool: outputs.pool as Address,
    depositFeeStore: outputs.depositFeeStore as Address,
    resolverGatewayUrl,
  })

  const manifest = {
    schemaVersion: "2",
    shared: {
      chainId,
      registry: outputs.registry,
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
      accountServiceUrl: env("OXIDE_SANDBOX_ACCOUNT_SERVICE_URL", `${hostUrl}:5060`),
    },
    versions: {
      [version]: {
        current: {
          version,
          gitSha: env("OXIDE_SANDBOX_GIT_SHA", "local"),
          timestamp: new Date().toISOString(),
          portal: outputs.portal,
          pool: outputs.pool,
          subsidyManager: outputs.subsidyManager,
          l2Token: outputs.l2Token,
          l2SipaBroadcaster: outputs.l2SipaBroadcaster,
          enclaveUrl,
          pcr0: env("OXIDE_SANDBOX_PCR0", "local"),
          rollupVersion: outputs.rollupVersion,
          frozenNotesRefundVerifier: outputs.frozenNotesRefundVerifier,
          frozenDepositRefundVerifier: outputs.frozenDepositRefundVerifier,
          unprocessedDepositRefundVerifier: outputs.unprocessedDepositRefundVerifier,
          frozenNotesRefundVkSha256: env("OXIDE_SANDBOX_FROZEN_NOTES_REFUND_VK_SHA256"),
          frozenDepositRefundVkSha256: env("OXIDE_SANDBOX_FROZEN_DEPOSIT_REFUND_VK_SHA256"),
          unprocessedDepositRefundVkSha256: env(
            "OXIDE_SANDBOX_UNPROCESSED_DEPOSIT_REFUND_VK_SHA256",
          ),
        },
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
        PORT: "5060",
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
        OXIDE_ENV_REGISTRY_URL: `${hostUrl}:8082/oxide/sandbox.json`,
        OXIDE_VERSION: version,
        OXIDE_RELAYER_MODES: "deposits,withdrawals",
        OXIDE_RELAYER_ALLOW_UNPROFITABLE: "true",
        L1_PRIVATE_KEY: env("L1_PRIVATE_KEY", DEFAULT_RELAYER_KEY),
      }),
    )
    atomicWrite(
      resolve("resolver-service/.env.sandbox"),
      envFile({
        OXIDE_RESOLVER_AZTEC_NODE_URL: aztecNodeUrl,
        OXIDE_RESOLVER_L1_RPC_URL: l1RpcUrl,
        OXIDE_RESOLVER_REGISTRY_ADDRESS: outputs.registry,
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
        OXIDE_RESOLVER_HTTP_PORT: "5070",
        OXIDE_RESOLVER_DATA_DIR: "data/sandbox-resolver",
      }),
    )
  }

  console.log(`Wrote oxide sandbox manifest: ${manifestPath}`)
  console.log(`Manifest URL: ${hostUrl}:8082/oxide/sandbox.json`)
  console.log(`Mobile env: EXPO_PUBLIC_NETWORK=sandbox EXPO_PUBLIC_OXIDE_ENV=local`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : error)
  process.exit(1)
})
