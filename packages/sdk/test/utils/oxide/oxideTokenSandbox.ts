import type { Account, BaseAccount } from "@aztec-labs/aztec.js/account"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { PXECreationOptions } from "@aztec-labs/pxe/server"
import type { SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee/testing"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import type { ViemClient } from "@aztec-labs/ethereum/types"
import { getInitialTestAccountsData } from "@aztec-labs/accounts/testing"
import { L1_CHAIN_ID, L1_RPC_URL } from "@obsidion/core/constants"
import type { FrozenDepositDescriptor } from "@obsidion/core/types"
import { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"
import { PortalFactoryContract } from "@oxide/l1-contracts/portal_factory.js"
import { TeeRegistryContract } from "@oxide/l1-contracts/tee_registry.js"
import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import { buildSpendMetadata } from "@oxide/oxide-client/spend_metadata.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import type { OxideTokenImmutables } from "@oxide/oxide-lib/token_immutables.js"
import type { PortalDomain } from "@oxide/oxide-lib/types.js"
import { deriveKeys } from "@aztec-labs/stdlib/keys"
import type { DepositSpendMetadataResolver } from "../../../src/oxide/index.js"
import { parseUnits } from "viem"
import { getContract, createPublicClient, createWalletClient, http } from "viem"
import type { Address, Hex, PublicClient, WalletClient } from "viem"
import { sharedStack } from "@obsidion/e2e-harness/suite-client"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"

import {
  type OxideTokenContract,
  type ContractService,
  type WithdrawalOptions,
  BroadcasterContract,
  DEFAULT_CONTRACTS,
  getBroadcasterArtifact,
  Network,
  TokenService,
  readOxideTokenImmutables,
} from "../../../src/index.js"
import type { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import { waitForSandboxL1ToL2Message } from "../../../src/utils/helper.js"
import {
  awaitTeeRegistrationMessage,
  registerTeeSigner,
  type TeeRegistration,
} from "../tee/registerTeeSigner.js"
import { LocalEnclave } from "../tee/local_enclave.js"
import { setupTest, testPxeDirectory } from "../helper.js"
import { shareTokenImmutables } from "./sandboxTokenImmutables.js"
import { lightWorld, memoSetup, snapshotKey } from "../../lightnode/snapshots.js"
import { computeStealthRecipientHash } from "../../../src/oxide/token/contentHash.js"
import {
  aztecL1WiringFromNodeInfo,
  deploySandboxOxidePortalStack,
  HARNESS_STABLECOIN_SUBSIDY,
  mintTestTokens,
  type PortalCapsOpts,
  type PublishL2Token,
  type RegistrationDeployOpts,
} from "../tee/oxidePortalHarness.js"

export const OXIDE_SANDBOX_RELAYER_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const

const SANDBOX_L1_RPC = process.env.SANDBOX_L1_RPC_URL || L1_RPC_URL.LOCAL

export type SandboxTeePortalStack = {
  l1Deployment: Awaited<ReturnType<typeof deploySandboxOxidePortalStack>>
  publicClient: PublicClient
  relayerWallet: WalletClient
  relayerPrivateKey: Hex
  teeRegistration: TeeRegistration
}

export type SandboxTeePortalStackOptions = {
  publishL2Token: PublishL2Token
  registration?: RegistrationDeployOpts
  caps?: PortalCapsOpts
  tokenName?: string
  tokenSymbol?: string
  existingTestToken?: Address
  relayerPrivateKey?: Hex
}

export async function tryDeploySandboxTeePortalStack(
  node: AztecNode,
  teeSigner: LocalTeeSigner,
  options: SandboxTeePortalStackOptions,
): Promise<SandboxTeePortalStack | null> {
  const httpUrl = SANDBOX_L1_RPC
  try {
    const probe = createPublicClient({ chain: foundry, transport: http(httpUrl) })
    await probe.getChainId()
  } catch {
    return null
  }

  const nodeInfo = await node.getNodeInfo()
  const l1Wiring = aztecL1WiringFromNodeInfo(nodeInfo)

  const publicClient = createPublicClient({
    chain: foundry,
    transport: http(httpUrl),
    pollingInterval: 50,
  })
  const relayerPrivateKey =
    options.relayerPrivateKey ??
    (sharedStack() ? (process.env.E2E_L1_PRIVATE_KEY as Hex) : generatePrivateKey())
  if (!options.relayerPrivateKey && !sharedStack())
    await publicClient.request({
      method: "anvil_setBalance",
      params: [privateKeyToAccount(relayerPrivateKey).address, `0x${(10n ** 21n).toString(16)}`],
    } as never)
  const relayerWallet = createWalletClient({
    account: privateKeyToAccount(relayerPrivateKey),
    chain: foundry,
    transport: http(httpUrl),
  })

  const l1Block = await publicClient.getBlock()
  const l1Deployment = await deploySandboxOxidePortalStack(
    relayerWallet,
    publicClient,
    l1Wiring,
    {
      pubKeyX: teeSigner.publicKey.x,
      pubKeyY: teeSigner.publicKey.y,
      ethAddress: teeSigner.ethAddress,
      encryptionPublicKey: teeSigner.encryptionPublicKey,
    },
    {
      relayerPrivateKey,
      l1Chain: foundry,
      l1RpcUrl: httpUrl,
      l1ChainTimestampMillis:
        Math.max(Number(l1Block.timestamp), Math.ceil(Date.now() / 1000)) * 1000,
      registration: options.registration,
      caps: options.caps,
      tokenName: options.tokenName,
      tokenSymbol: options.tokenSymbol,
      existingTestToken: options.existingTestToken,
      publishL2Token: options.publishL2Token,
    },
  )
  const teeRegistration = await registerTeeSigner({
    signer: teeSigner,
    teeRegistry: l1Deployment.teeRegistry,
    fixture: l1Deployment.fixture,
    l1Client: createExtendedL1Client([httpUrl], relayerPrivateKey, foundry),
    network: Network.SANDBOX,
  })

  return { l1Deployment, publicClient, relayerWallet, relayerPrivateKey, teeRegistration }
}

export function sandboxPortalDomain(
  stack: SandboxTeePortalStack,
  rollupVersion: bigint,
): PortalDomain {
  return {
    l1Portal: stack.l1Deployment.portal.address,
    l2Token: stack.l1Deployment.l2Token,
    teeRegistry: stack.l1Deployment.teeRegistry.address,
    l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
    rollupVersion,
  }
}

export function linkSandboxTeeSigner(
  teeSigner: LocalTeeSigner,
  stack: SandboxTeePortalStack,
): { localTeeSigner: LocalTeeSigner; teeSigner: RegisteredTeeSigner } {
  const localTeeSigner = teeSigner.withPortalLink({
    l1Portal: stack.l1Deployment.portal.address,
    l2Token: stack.l1Deployment.l2Token,
    teeRegistry: stack.l1Deployment.teeRegistry.address,
  })
  return {
    localTeeSigner,
    teeSigner: new LocalEnclave(localTeeSigner, stack.teeRegistration.leafIndex),
  }
}

export function shareSandboxTokenImmutables(
  token: AztecAddress,
  immutables: OxideTokenImmutables,
): void {
  shareTokenImmutables(token, async () => immutables)
}

export function shareStackTokenImmutables(
  client: PublicClient,
  ...tuples: { l2Token: string; portal: string }[]
): void {
  for (const { l2Token, portal } of tuples)
    shareTokenImmutables(AztecAddress.fromStringUnsafe(l2Token), () =>
      readOxideTokenImmutables(
        new OxidePortalContract(client as unknown as ViemClient, portal as Address),
      ),
    )
}

export function publishThrough(
  tokenService: TokenService,
  deployer: Account,
): { publishL2Token: PublishL2Token; published: () => OxideTokenContract } {
  let token: OxideTokenContract | undefined
  return {
    publishL2Token: async (immutables) => {
      token = await tokenService.publishToken(immutables, { deployerAccount: deployer })
      shareSandboxTokenImmutables(token.address, immutables)
      return token.address
    },
    published: () => {
      if (!token) throw new Error("The sandbox L2 token is not published")
      return token
    },
  }
}

const mockErc20ApproveAbi = [
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ type: "bool" }],
  },
] as const

const MESSAGE_WAIT_SECONDS = 300

export async function l1PortalDeposit(params: {
  oxideStack: SandboxTeePortalStack
  recipient: AztecAddress
  amount: bigint
  sharedSecretFr: Fr
}): Promise<FrozenDepositDescriptor> {
  const portalAddr = params.oxideStack.l1Deployment.tokenPortal as Address
  const recipientHashHex = await computeStealthRecipientHash(
    params.sharedSecretFr.toBigInt(),
    params.recipient,
  )
  const recipientHashFr = Fr.fromHexString(recipientHashHex)

  const { relayerWallet, publicClient, l1Deployment } = params.oxideStack
  const relayerAddr = relayerWallet.account?.address
  if (!relayerAddr) {
    throw new Error("l1PortalDeposit: relayer wallet has no account")
  }

  await mintTestTokens(
    relayerWallet,
    publicClient,
    l1Deployment.testToken,
    relayerAddr,
    params.amount,
  )

  const erc20 = getContract({
    address: l1Deployment.testToken,
    abi: mockErc20ApproveAbi,
    client: { public: publicClient, wallet: relayerWallet },
  })
  const approveHash = await erc20.write.approve([portalAddr, params.amount], {
    account: relayerWallet.account!,
    chain: relayerWallet.chain,
  })
  await publicClient.waitForTransactionReceipt({ hash: approveHash })

  const { event, receipt } = await l1Deployment.portal.deposit(recipientHashFr, params.amount, {
    waitForReceipt: true,
  })
  if (!event || !receipt) {
    throw new Error("l1PortalDeposit: Deposit event missing from L1 receipt")
  }
  return {
    messageKey: event.messageKey.toString(),
    messageLeafIndex: String(event.leafIndex),
    l1BlockNumber: String(receipt.blockNumber),
    sharedSecretSalt: params.sharedSecretFr.toString(),
    amount: String(event.amount),
  }
}

export async function l1DepositAndClaimPrivateBalance(params: {
  oxideStack: SandboxTeePortalStack
  wallet: ObsidionWalletTest
  recipient: AztecAddress
  amount: bigint
  sharedSecretFr: Fr
  tokenContract: OxideTokenContract
  nodeUrl?: string
}): Promise<FrozenDepositDescriptor> {
  const { wallet } = params
  const deposit = await l1PortalDeposit(params)

  await waitForSandboxL1ToL2Message(wallet.node, Fr.fromString(deposit.messageKey), {
    timeoutSeconds: MESSAGE_WAIT_SECONDS,
    nodeUrl: params.nodeUrl,
  })

  await wallet.atAnchor(
    () =>
      params.tokenContract
        .withWallet(wallet)
        .methods.store_deposit(
          new Fr(BigInt(deposit.messageLeafIndex)),
          params.amount,
          params.recipient,
          params.sharedSecretFr,
        )
        .simulate({ from: params.recipient }),
    { fresh: true },
  )
  return deposit
}

export type OxideTokenSandbox = {
  wallet: ObsidionWalletTest
  node: AztecNode
  contractService: ContractService
  sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  accounts: BaseAccount[]
  secretKeys: Fr[]
  tokenService: TokenService
  withdrawal: WithdrawalOptions
  tokenContract: OxideTokenContract
  teeSigner: RegisteredTeeSigner
  localTeeSigner: LocalTeeSigner
  portalDomain: PortalDomain
  oxideStack: SandboxTeePortalStack
  resolveSpendMetadata: SpendMetadataResolver
  resolveDepositSpendMetadata: DepositSpendMetadataResolver
  rollupVersion: bigint
  bridgeSharedSecret: Fr
  tokenDecimals: number
  fundPrivateBalance(params: {
    amount: bigint
    recipient?: AztecAddress
    claimSender?: BaseAccount
    sharedSecret?: Fr
  }): Promise<FrozenDepositDescriptor>
}

export type OxideTokenSandboxOptions = {
  existingTestToken?: Address
  relayerPrivateKey?: Hex
  holderAccountIndex?: number
  relayerAccountIndex?: number
  initialFundHuman?: string
  tokenName?: string
  tokenSymbolOnChain?: string
  simulatedSimulations?: boolean
  registration?: RegistrationDeployOpts
  caps?: PortalCapsOpts
  pxeOptions?: PXECreationOptions
}

type SandboxCore = {
  setup: Awaited<ReturnType<typeof setupTest>>
  relayerAccount: BaseAccount
  tokenService: TokenService
  unlinked: LocalTeeSigner
  oxideStack: SandboxTeePortalStack
  tokenContract: OxideTokenContract
  tokenDecimals: number
  rollupVersion: bigint
  bridgeSharedSecret: Fr
  broadcaster: AztecAddress
}

type SandboxRecipe = {
  rollupVersion: bigint
  tokenDecimals: number
  bridgeSharedSecret: Fr
  broadcaster: AztecAddress
  tokenContract: AztecAddress
  teeKey: unknown
  relayerPrivateKey: Hex
  teeRegistration: TeeRegistration
  l1Deployment: Record<string, unknown>
}

function sandboxAccounts(setup: SandboxCore["setup"], opts: OxideTokenSandboxOptions) {
  const { holderAccountIndex = 2, relayerAccountIndex = 0 } = opts
  const relayerAccount = setup.accounts[relayerAccountIndex]
  const holderAccount = setup.accounts[holderAccountIndex]
  if (!relayerAccount || !holderAccount) {
    throw new Error(
      `setupOxideTokenSandbox: setupTest produced ${setup.accounts.length} account(s); ` +
        `need indices ${relayerAccountIndex} (relayer) and ${holderAccountIndex} (holder)`,
    )
  }
  return { relayerAccount, holderAccount }
}

const unlinkedLink = () => ({
  l1Portal: EthAddress.ZERO,
  l2Token: AztecAddress.ZERO,
  teeRegistry: EthAddress.ZERO,
})

async function buildSandboxCore(opts: OxideTokenSandboxOptions): Promise<SandboxCore> {
  const { initialFundHuman = "1000", tokenName = "DAI", tokenSymbolOnChain = "DAI" } = opts
  const setup = await setupTest(opts.pxeOptions)
  const { wallet, node, contractService } = setup
  const { relayerAccount, holderAccount } = sandboxAccounts(setup, opts)

  const rollupVersion = BigInt((await wallet.node.getNodeInfo()).rollupVersion)
  const tokenService = await TokenService.create(wallet, holderAccount)
  const unlinked = LocalTeeSigner.random(unlinkedLink())
  const publisher = publishThrough(tokenService, relayerAccount)
  const oxideStack = await tryDeploySandboxTeePortalStack(node, unlinked, {
    publishL2Token: publisher.publishL2Token,
    existingTestToken: opts.existingTestToken,
    relayerPrivateKey: opts.relayerPrivateKey,
    registration: opts.registration,
    caps: opts.caps,
    tokenName,
    tokenSymbol: tokenSymbolOnChain,
  })
  if (!oxideStack) {
    throw new Error(
      "Oxide-token tests require Anvil on L1 (same host as `aztec start --local-network`). " +
        "Could not reach L1 RPC — need the portal deploy, TEE registration and an L1 deposit.",
    )
  }
  const tokenContract = publisher.published()
  await contractService.setContractAddress(DEFAULT_CONTRACTS.oxideToken, tokenContract.address)
  const tokenDecimals = (await tokenService.fetchTokenInformation()).decimals
  await awaitTeeRegistrationMessage({
    wallet,
    registration: oxideStack.teeRegistration,
    network: Network.SANDBOX,
  })
  tokenService.setTeeSigner(linkSandboxTeeSigner(unlinked, oxideStack).teeSigner)

  const bridgeSharedSecret = Fr.random()
  await l1DepositAndClaimPrivateBalance({
    oxideStack,
    wallet,
    recipient: relayerAccount.getAddress(),
    amount: parseUnits(initialFundHuman, tokenDecimals),
    sharedSecretFr: bridgeSharedSecret,
    tokenContract,
  })

  const broadcasterArtifact = await getBroadcasterArtifact()
  const { contract: broadcaster } = await BroadcasterContract.deploy(
    wallet,
    broadcasterArtifact,
  ).send({
    from: relayerAccount.getAddress(),
    fee: { paymentMethod: setup.sponsoredFeePaymentMethod },
  })

  return {
    setup,
    relayerAccount,
    tokenService,
    unlinked,
    oxideStack,
    tokenContract,
    tokenDecimals,
    rollupVersion,
    bridgeSharedSecret,
    broadcaster: broadcaster.address,
  }
}

function sandboxRecipe(core: SandboxCore): SandboxRecipe {
  const { portal, teeRegistry, portalFactory, ...l1Deployment } = core.oxideStack.l1Deployment
  return {
    rollupVersion: core.rollupVersion,
    tokenDecimals: core.tokenDecimals,
    bridgeSharedSecret: core.bridgeSharedSecret,
    broadcaster: core.broadcaster,
    tokenContract: core.tokenContract.address,
    teeKey: (core.unlinked as unknown as { privateKey: unknown }).privateKey,
    relayerPrivateKey: core.oxideStack.relayerPrivateKey,
    teeRegistration: core.oxideStack.teeRegistration,
    l1Deployment: {
      ...l1Deployment,
      portal: portal.address.toString(),
      teeRegistry: teeRegistry.address.toString(),
      portalFactory: portalFactory.address.toString(),
    },
  }
}

async function restoreSandboxCore(
  opts: OxideTokenSandboxOptions,
  recipe: SandboxRecipe,
): Promise<SandboxCore> {
  const setup = await setupTest(opts.pxeOptions)
  const { wallet, contractService } = setup
  const { relayerAccount, holderAccount } = sandboxAccounts(setup, opts)
  const deployment = recipe.l1Deployment as Record<string, unknown> & {
    immutables: OxideTokenImmutables
  }

  shareSandboxTokenImmutables(recipe.tokenContract, deployment.immutables)
  await contractService.setContractAddress(DEFAULT_CONTRACTS.oxideToken, recipe.tokenContract)
  const tokenService = await TokenService.create(wallet, holderAccount, recipe.tokenContract)
  const tokenContract = await (
    tokenService as unknown as { requireBridgeContract(): Promise<OxideTokenContract> }
  ).requireBridgeContract()

  const fresh = LocalTeeSigner.random(unlinkedLink()) as unknown as {
    portalLink: unknown
    budget: unknown
  }
  const unlinked: LocalTeeSigner = new (LocalTeeSigner as unknown as new (
    ...args: unknown[]
  ) => LocalTeeSigner)(recipe.teeKey, fresh.portalLink, fresh.budget)

  const publicClient = createPublicClient({
    chain: foundry,
    transport: http(SANDBOX_L1_RPC),
    pollingInterval: 50,
  })
  const relayerWallet = createWalletClient({
    account: privateKeyToAccount(recipe.relayerPrivateKey),
    chain: foundry,
    transport: http(SANDBOX_L1_RPC),
  })
  const extended = createExtendedL1Client([SANDBOX_L1_RPC], recipe.relayerPrivateKey, foundry)
  const l1Deployment = {
    ...deployment,
    portal: new OxidePortalContract(extended as never, deployment.portal as Address),
    teeRegistry: new TeeRegistryContract(extended as never, deployment.teeRegistry as Address),
    portalFactory: new PortalFactoryContract(
      extended as never,
      deployment.portalFactory as Address,
    ),
  } as unknown as SandboxTeePortalStack["l1Deployment"]
  const oxideStack: SandboxTeePortalStack = {
    l1Deployment,
    publicClient,
    relayerWallet,
    relayerPrivateKey: recipe.relayerPrivateKey,
    teeRegistration: recipe.teeRegistration,
  }
  tokenService.setTeeSigner(linkSandboxTeeSigner(unlinked, oxideStack).teeSigner)

  return {
    setup,
    relayerAccount,
    tokenService,
    unlinked,
    oxideStack,
    tokenContract,
    tokenDecimals: recipe.tokenDecimals,
    rollupVersion: recipe.rollupVersion,
    bridgeSharedSecret: recipe.bridgeSharedSecret,
    broadcaster: recipe.broadcaster,
  }
}

async function finishSandbox(core: SandboxCore): Promise<OxideTokenSandbox> {
  const { setup, relayerAccount, tokenService, oxideStack, tokenContract, bridgeSharedSecret } =
    core
  const { wallet, node, contractService, sponsoredFeePaymentMethod, accounts } = setup
  const { localTeeSigner, teeSigner } = linkSandboxTeeSigner(core.unlinked, oxideStack)
  tokenService.setTeeSigner(teeSigner)

  const accountsData = await getInitialTestAccountsData()
  const spendKeysByAddress = new Map(
    accounts.map((account, i) => [account.getAddress().toString(), accountsData[i]!]),
  )
  const resolveSpendMetadata: SpendMetadataResolver = async (nullified) => {
    const accountData = spendKeysByAddress.get(nullified.owner.toString())
    if (!accountData) {
      throw new Error(`No test account data for nullified note owner ${nullified.owner}`)
    }
    return buildSpendMetadata({
      secret: accountData.secret,
      salt: accountData.salt,
      signingKey: accountData.signingKey,
      initializerless: accountData.type === "schnorr_initializerless",
      creationTxHash: nullified.creationTxHash,
    })
  }
  const accountsByAddress = new Map(
    accounts.map((account) => [account.getAddress().toString(), account]),
  )
  const resolveDepositSpendMetadata: DepositSpendMetadataResolver = async (recipient) => {
    const account = accountsByAddress.get(recipient.toString())
    const accountData = spendKeysByAddress.get(recipient.toString())
    if (!account || !accountData) {
      throw new Error(`No test account data for deposit claim recipient ${recipient}`)
    }
    return {
      ownerAddressPreimage: account.getCompleteAddress(),
      masterNullifierHidingKey: (await deriveKeys(accountData.secret))
        .masterNullifierHidingSecretKey,
    }
  }

  const fundPrivateBalance: OxideTokenSandbox["fundPrivateBalance"] = ({
    amount,
    recipient,
    claimSender,
    sharedSecret,
  }) => {
    return l1DepositAndClaimPrivateBalance({
      oxideStack,
      wallet,
      recipient: recipient ?? (claimSender ?? relayerAccount).getAddress(),
      amount,
      sharedSecretFr: sharedSecret ?? bridgeSharedSecret,
      tokenContract,
    })
  }

  return {
    wallet,
    node,
    contractService,
    sponsoredFeePaymentMethod,
    accounts,
    secretKeys: setup.secretKeys,
    tokenService,
    withdrawal: {
      l1: oxideStack.publicClient,
      tuple: {
        portal: oxideStack.l1Deployment.tokenPortal,
        token: oxideStack.l1Deployment.testToken,
        l2Token: tokenContract.address.toString(),
        plainWithdrawalExecutor: oxideStack.l1Deployment.plainWithdrawalExecutor,
        stablecoinWithdrawalExecutor: oxideStack.l1Deployment.stablecoinWithdrawalExecutor,
        stablecoinWithdrawalSubsidy: HARNESS_STABLECOIN_SUBSIDY,
        l2Broadcaster: core.broadcaster.toString(),
      },
      stablecoin: { route: "DAI" },
    },
    tokenContract,
    teeSigner,
    localTeeSigner,
    portalDomain: sandboxPortalDomain(oxideStack, core.rollupVersion),
    oxideStack,
    resolveSpendMetadata,
    resolveDepositSpendMetadata,
    rollupVersion: core.rollupVersion,
    bridgeSharedSecret,
    tokenDecimals: core.tokenDecimals,
    fundPrivateBalance,
  }
}

export async function setupOxideTokenSandbox(
  opts: OxideTokenSandboxOptions = {},
): Promise<OxideTokenSandbox> {
  let key: string | undefined
  if (lightWorld() && !opts.existingTestToken && !opts.relayerPrivateKey) {
    try {
      key = snapshotKey({ setup: "oxideTokenSandbox", opts })
    } catch {
      key = undefined
    }
  }
  if (!key) return finishSandbox(await buildSandboxCore(opts))
  return memoSetup({
    key,
    pxeDirectory: () => testPxeDirectory(),
    build: async () => {
      const core = await buildSandboxCore(opts)
      return { result: await finishSandbox(core), recipe: sandboxRecipe(core) }
    },
    restore: async (recipe: SandboxRecipe) => finishSandbox(await restoreSandboxCore(opts, recipe)),
  })
}
