import { readFileSync } from "fs"
import { resolve as resolvePath } from "path"
import { Fr, type Fq } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Gas, GasSettings } from "@aztec-labs/stdlib/gas"
import { deriveMasterIncomingViewingSecretKey } from "@aztec-labs/stdlib/keys"
import {
  TESTNET_V6_NODE_URL,
  AZTEC_NODE_API_KEY,
  DEFAULT_CONTRACTS,
} from "@obsidion/core/constants"

import {
  ContractService,
  EcdsaK256AlphaAuthProvider,
  Network,
  NodeContractServiceStorage,
  type ObsidionAccount,
  ObsidionFeeJuicePaymentMethod,
  PasswordFPCPaymentMethod,
  createNode,
} from "../../src/index.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import { buildSpendMetadata } from "@oxide/oxide-client/spend_metadata.js"
import { NO_FROM, type Account, type Salt } from "@aztec-labs/aztec.js/account"
import { ContractInitializationStatus } from "@aztec-labs/aztec.js/wallet"

export interface SetupTestnetOptions {
  accountType?: "alpha" | "schnorr"
  secretKey?: Fr
  signingKey?: Buffer
  dataDirectory?: string
  attachTeeSigner?: boolean
  loadTeeSigner?(
    l1RpcUrl: string,
    contractService: ContractService,
  ): Promise<RegisteredTeeSigner | undefined>
  deployAccount?: boolean
}

export interface TestnetSetupResult {
  wallet: ObsidionWalletTest
  account: Account
  fromAddress: AztecAddress
  secretKey: Fr
  authProvider?: EcdsaK256AlphaAuthProvider
  sponsoredFeePaymentMethod: ObsidionFeeJuicePaymentMethod
  sponsorFpcAddress: AztecAddress
  passwordFpcAddress?: AztecAddress
  passwordFeePaymentMethod?: PasswordFPCPaymentMethod
  teardown: () => Promise<void>
  teeSigner?: RegisteredTeeSigner
  resolveSpendMetadata?: SpendMetadataResolver
}

const TESTNET_FEE_MULTIPLIER = 2n

export async function setupTestnet(options?: SetupTestnetOptions): Promise<TestnetSetupResult> {
  const nodeUrl = process.env.TESTNET_NODE_URL_OVERRIDE ?? TESTNET_V6_NODE_URL
  const profilePath =
    process.env.TESTNET_PROFILE_PATH ??
    resolvePath(__dirname, "../../../backend/config-service/profiles/staging-v5.json")
  const oxideManifestUrl = process.env.OXIDE_MANIFEST_URL
  const oxidePortal = process.env.OXIDE_PORTAL
  if (!oxideManifestUrl || !oxidePortal) {
    throw new Error(
      "[setupTestnet] OXIDE_MANIFEST_URL and OXIDE_PORTAL are required — the token overlay and " +
        "the TEE signer resolve through the oxide manifest pointer.",
    )
  }
  console.log(`[setupTestnet] node: ${nodeUrl}`)
  console.log(`[setupTestnet] profile: ${profilePath}`)
  console.log(`[setupTestnet] oxide manifest: ${oxideManifestUrl} (${oxidePortal})`)

  const node = createNode(nodeUrl, AZTEC_NODE_API_KEY)
  const storage = new NodeContractServiceStorage(Network.TESTNET)
  const profile = JSON.parse(readFileSync(profilePath, "utf-8")) as {
    current?: string
    versions?: Record<string, { contracts?: Record<string, { address?: string }> }>
  }
  const contracts = profile.versions?.[profile.current ?? ""]?.contracts ?? {}
  for (const name of [DEFAULT_CONTRACTS.sponsorFPC, DEFAULT_CONTRACTS.passwordFPC]) {
    const address = contracts[name]?.address
    if (typeof address === "string" && address.length > 0) {
      await storage.setContractAddress(name, AztecAddress.fromStringUnsafe(address))
    }
  }
  const wallet = await ObsidionWalletTest.create(
    node,
    { proverEnabled: true, dataDirectory: options?.dataDirectory },
    undefined,
    {
      contractService: (node, pxe) =>
        new ContractService(storage, node, pxe, Network.TESTNET, {
          source: "local-ledger",
          oxideEnvProfile: {
            manifestUrl: oxideManifestUrl,
            portal: oxidePortal,
            expectedGitSha: process.env.OXIDE_EXPECTED_GIT_SHA || undefined,
          },
        }),
    },
  )

  const contractService = wallet.contractService

  await contractService.registerContractWithName(DEFAULT_CONTRACTS.sponsorFPC)
  const sponsorFpcAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC)
  if (!sponsorFpcAddress) {
    throw new Error(`[setupTestnet] sponsorFPC has no address in the profile ${profilePath}`)
  }
  console.log(`[setupTestnet] sponsorFPC: ${sponsorFpcAddress.toString()}`)

  let passwordFpcAddress: AztecAddress | undefined
  if (options?.attachTeeSigner) {
    await contractService.registerContractWithName(DEFAULT_CONTRACTS.oxideToken)
    await contractService.registerContractWithName(DEFAULT_CONTRACTS.passwordFPC)
    passwordFpcAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.passwordFPC)
  }

  const minFees = await wallet.node.getCurrentMinFees()
  const maxFeesPerGas = minFees.mul(TESTNET_FEE_MULTIPLIER)
  const { txsLimits } = await wallet.node.getNodeInfo()
  const gasSettings = GasSettings.fallback({ maxFeesPerGas, gasLimits: Gas.from(txsLimits.gas) })
  const sponsoredFeePaymentMethod = new ObsidionFeeJuicePaymentMethod(
    sponsorFpcAddress,
    gasSettings,
  )
  const fpcPassword = process.env.FPC_PASSWORD
  const passwordFeePaymentMethod =
    passwordFpcAddress && fpcPassword
      ? new PasswordFPCPaymentMethod(fpcPassword, passwordFpcAddress, gasSettings)
      : undefined

  ;(wallet as any).completeFeeOptions = async function (config: any): Promise<any> {
    const { gasSettings: configGas, feePayer } = config
    const maxFeesPerGas =
      configGas?.maxFeesPerGas ??
      (await this.aztecNode.getCurrentMinFees()).mul(TESTNET_FEE_MULTIPLIER)
    const { txsLimits: limits } = await this.aztecNode.getNodeInfo()
    const fullGasSettings =
      configGas?.gasLimits && configGas?.teardownGasLimits
        ? configGas
        : GasSettings.fallback({ maxFeesPerGas, gasLimits: Gas.from(limits.gas) })

    if (!feePayer) {
      const obsidionFpcMethod = new ObsidionFeeJuicePaymentMethod(
        sponsorFpcAddress,
        fullGasSettings,
      )
      return {
        gasSettings: fullGasSettings,
        walletFeePaymentMethod: obsidionFpcMethod,
        accountFeePaymentMethodOptions: 0,
      }
    }

    const accountFeePaymentMethodOptions = config.from?.equals?.(feePayer) ? 2 : 0
    return {
      gasSettings: fullGasSettings,
      walletFeePaymentMethod: undefined,
      accountFeePaymentMethodOptions,
    }
  }

  const origGetDefaultSendOptions = (wallet as any).getDefaultSendOptions.bind(wallet)
  ;(wallet as any).getDefaultSendOptions = async function (from: AztecAddress, opts?: any) {
    if (opts) return origGetDefaultSendOptions(from, opts)
    return {
      from,
      fee: { paymentMethod: passwordFeePaymentMethod ?? sponsoredFeePaymentMethod, gasSettings },
    }
  }

  const accountType = options?.accountType ?? "alpha"
  const secretKey = options?.secretKey ?? Fr.random()

  let account: Account
  let authProvider: EcdsaK256AlphaAuthProvider | undefined
  let schnorrSigningKey: Fq | undefined
  const schnorrSalt: Salt = Fr.ONE

  if (accountType === "schnorr") {
    schnorrSigningKey = deriveMasterIncomingViewingSecretKey(secretKey)
    const manager = await wallet.createSchnorrAccount(secretKey, schnorrSalt, schnorrSigningKey)
    account = await manager.getAccount()
    if (options?.deployAccount) {
      const meta = await wallet.getContractMetadata(account.getAddress())
      if (meta.initializationStatus !== ContractInitializationStatus.INITIALIZED) {
        console.log(
          `[setupTestnet] deploying schnorr account ${account.getAddress().toString()}...`,
        )
        const deployMethod = await manager.getDeployMethod()
        const deploySendOptions = {
          from: NO_FROM,
          universalDeploy: true,
          contractAddressSalt: new Fr(schnorrSalt),
          fee: { paymentMethod: sponsoredFeePaymentMethod, gasSettings },
        }
        await deployMethod.send(deploySendOptions)
        console.log("[setupTestnet] schnorr account deployed")
      } else {
        console.log("[setupTestnet] schnorr account already initialized on-chain")
      }
    }
  } else {
    const signingKey = options?.signingKey ?? new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    authProvider = new EcdsaK256AlphaAuthProvider(signingKey)
    account = await wallet.createObsidionAccount(secretKey, authProvider)
  }
  const fromAddress = account.getAddress()
  console.log(
    `[setupTestnet] ${accountType} account: ${fromAddress.toString()} ` +
      `(keys: ${options?.secretKey ? "fixed" : "fresh"})`,
  )

  let teeSigner: RegisteredTeeSigner | undefined
  let resolveSpendMetadata: SpendMetadataResolver | undefined
  if (options?.attachTeeSigner) {
    if (!(await contractService.oxideTuple())) {
      throw new Error("[setupTestnet] attachTeeSigner: oxide manifest tuple unavailable")
    }
    const l1RpcUrl = process.env.TESTNET_L1_RPC_URL
    if (!l1RpcUrl) {
      throw new Error(
        "[setupTestnet] attachTeeSigner needs TESTNET_L1_RPC_URL (L1 JSON-RPC for the testnet binding)",
      )
    }
    if (!options.loadTeeSigner) {
      throw new Error(
        "[setupTestnet] attachTeeSigner needs a front-end supplied loadTeeSigner callback",
      )
    }
    teeSigner = await options.loadTeeSigner(l1RpcUrl, contractService)
    if (!teeSigner) {
      throw new Error("[setupTestnet] attachTeeSigner: TEE signer failed to load from oxide tuple")
    }
    if (accountType === "schnorr") {
      const sgk = schnorrSigningKey!
      resolveSpendMetadata = async (nullified) => {
        if (!nullified.owner.equals(fromAddress)) {
          throw new Error(
            `[setupTestnet] spend-metadata owner mismatch: ${nullified.owner} != ${fromAddress}`,
          )
        }
        return buildSpendMetadata({
          secret: secretKey,
          salt: schnorrSalt,
          signingKey: sgk,
          creationTxHash: nullified.creationTxHash,
        })
      }
    } else {
      resolveSpendMetadata = await (account as ObsidionAccount).makeSpendMetadataResolver()
    }
    console.log("[setupTestnet] TEE signer attached")
  }

  return {
    wallet,
    account,
    fromAddress,
    secretKey,
    authProvider,
    sponsoredFeePaymentMethod,
    sponsorFpcAddress,
    passwordFpcAddress,
    passwordFeePaymentMethod,
    teeSigner,
    resolveSpendMetadata,
    teardown: async () => {
      if (options) {
        await wallet.stop()
      }
    },
  }
}

export function skipUnlessTestnet(): boolean {
  return process.env.TESTNET_SKIP === "1"
}
