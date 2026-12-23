/**
 * Oxide-token tests that drive oxide DA (TEE-attested transfers / withdraws) need a TEE signer
 * registered on the portal's `TeeRegistry` whose registration message is in the L1->L2 tree:
 * the token checks every signed operation against it.
 *
 * This helper deploys the L1 Nitro stack, publishes the counterfactual L2 token for its portal and
 * registers the signer (see `./tee/registerTeeSigner.ts`), trimmed for token-only tests.
 */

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
import { SignatureBudget } from "@oxide/tee-enclave/signature_budget.js"
import type { EnclaveKeyMaterial } from "@oxide/tee-enclave/worker_data.js"
import { buildSpendMetadata } from "@oxide/oxide-client/spend_metadata.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import type { P256PublicKey } from "@oxide/oxide-lib/encryption.js"
import type { OxideTokenImmutables } from "@oxide/oxide-lib/token_immutables.js"
import { PortalLink, type PortalDomain } from "@oxide/oxide-lib/types.js"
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
  type ExecutorRail,
  type WithdrawalDeployment,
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
import {
  attestedEnclave,
  enclaveKeysRecipe,
  generateEnclaveKeys,
  restoreEnclaveKeys,
  type EnclaveKeys,
  type EnclaveKeysRecipe,
} from "../tee/sandboxEnclave.js"
import { setupTest, testPxeDirectory } from "../helper.js"
import { shareTokenImmutables } from "./sandboxTokenImmutables.js"
import { lightWorld, memoSetup, snapshotKey } from "../../lightnode/snapshots.js"
import { computeStealthRecipientHash } from "../../../src/oxide/token/contentHash.js"
import {
  aztecL1WiringFromNodeInfo,
  deploySandboxOxidePortalStack,
  HARNESS_FEE_BENEFICIARY,
  HARNESS_WITHDRAWAL_FEE,
  mintTestTokens,
  type PortalCapsOpts,
  type PublishL2Token,
  type RegistrationDeployOpts,
} from "../tee/oxidePortalHarness.js"

/** Anvil account #0 — the sandbox portal admin/relayer key. */
export const OXIDE_SANDBOX_RELAYER_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const

/** L1 RPC for the oxide-token sandbox; override to run beside another anvil. */
const SANDBOX_L1_RPC = process.env.SANDBOX_L1_RPC_URL || L1_RPC_URL.LOCAL

export type SandboxTeePortalStack = {
  l1Deployment: Awaited<ReturnType<typeof deploySandboxOxidePortalStack>>
  publicClient: PublicClient
  relayerWallet: WalletClient
  /** Signs every L1 tx of this stack. Its own key: files run side by side, and the sequencer
   *  publishes from anvil #0, so a shared signer races on its nonce. */
  relayerPrivateKey: Hex
  /** The stack's TEE signer on its `TeeRegistry`. */
  teeRegistration: TeeRegistration
}

export type SandboxTeePortalStackOptions = {
  /** Publishes the stack's L2 token for the portal the factory predicts. */
  publishL2Token: PublishL2Token
  registration?: RegistrationDeployOpts
  caps?: PortalCapsOpts
  tokenName?: string
  tokenSymbol?: string
  /** Binds the portal to this underlying ERC20 instead of a fresh test token. */
  existingTestToken?: Address
  /** Signs the stack's L1 txs; the minter of `existingTestToken`. Default: a fresh funded key. */
  relayerPrivateKey?: Hex
  /** The key requests to the TEE are sealed to. Default: `teeSigner`'s own, which opens nothing. */
  encryptionPublicKey?: P256PublicKey
}

/**
 * Deploy the L1 stack with its L2 token and register `teeSigner` on its `TeeRegistry`. Null when
 * the L1 RPC is unreachable. The registration message still has to reach L2:
 * {@link awaitTeeRegistrationMessage}.
 */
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

  // Anvil mines each tx as it arrives, but viem's foundry chain has no block time, so its
  // receipt waits would poll every 4s.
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

  const encryptionPublicKey = options.encryptionPublicKey ?? teeSigner.encryptionPublicKey
  const l1Block = await publicClient.getBlock()
  const l1Deployment = await deploySandboxOxidePortalStack(
    relayerWallet,
    publicClient,
    l1Wiring,
    {
      pubKeyX: teeSigner.publicKey.x,
      pubKeyY: teeSigner.publicKey.y,
      // ethAddress is derived on-chain from the secp pubkey; TEEDraftKeys keeps
      // the field for the post-registration eth-address lookup helpers, but the
      // fixture no longer takes it as a separate input.
      ethAddress: teeSigner.ethAddress,
      encryptionPublicKey,
    },
    {
      relayerPrivateKey,
      l1Chain: foundry,
      l1RpcUrl: httpUrl,
      // max(chain, wall): registerTeeSigner warps a lagging chain UP to wall clock before
      // registering, so a fixture minted at a chain time > TEE_ATTESTATION_MAX_AGE behind wall
      // would arrive stale; an ahead-of-wall chain needs chain time instead.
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
    signer: {
      publicKey: teeSigner.publicKey,
      ethAddress: teeSigner.ethAddress,
      encryptionPublicKey,
    },
    teeRegistry: l1Deployment.teeRegistry,
    fixture: l1Deployment.fixture,
    l1Client: createExtendedL1Client([httpUrl], relayerPrivateKey, foundry),
    network: Network.SANDBOX,
  })

  return { l1Deployment, publicClient, relayerWallet, relayerPrivateKey, teeRegistration }
}

/** The portal domain of `stack`: what its TEE signs operations under. */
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

/**
 * `teeSigner` bound to `stack`'s portal, and the `RegisteredTeeSigner` the wallet signs with once
 * the registration message is on L2.
 */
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

/** Hands every sandbox test wallet the immutables of a token this harness published. */
export function shareSandboxTokenImmutables(
  token: AztecAddress,
  immutables: OxideTokenImmutables,
): void {
  shareTokenImmutables(token, async () => immutables)
}

/** Hands every sandbox test wallet the immutables of the shared stack's tokens, read from their L1 portals. */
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

/**
 * A {@link PublishL2Token} that publishes through `tokenService` from `deployer`; `published` reads
 * the token once it ran.
 */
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

/** Minimal ERC20 surface for `approve` beside {@link mintTestTokens}. */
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

/**
 * Lock underlying on L1 (`OxidePortal.deposit`) for `recipient`. Returns the deposit's public refund
 * inputs; the L2 does not see it until a checkpoint absorbs its message.
 */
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

/**
 * `l1PortalDeposit`, then record it on L2 as a `Deposit` via the `store_deposit` simulation. The
 * recipient's first transfer/withdraw consumes the deposit on-chain — no explicit claim, and the
 * simulation yields no tx receipt.
 */
export async function l1DepositAndClaimPrivateBalance(params: {
  oxideStack: SandboxTeePortalStack
  wallet: ObsidionWalletTest
  recipient: AztecAddress
  amount: bigint
  sharedSecretFr: Fr
  tokenContract: OxideTokenContract
  /** URL of `wallet`'s node, when it is not the default sandbox node. */
  nodeUrl?: string
}): Promise<FrozenDepositDescriptor> {
  const { wallet } = params
  const deposit = await l1PortalDeposit(params)

  await waitForSandboxL1ToL2Message(wallet.node, Fr.fromString(deposit.messageKey), {
    timeoutSeconds: MESSAGE_WAIT_SECONDS,
    nodeUrl: params.nodeUrl,
  })

  // The Deposit capsule is written under the recipient's scope, so the store simulation
  // runs with the recipient as `from`. The message is in a recent block: read at the chain head.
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

/** The sandbox's burn to its recipient, which a release offer completes into a `WithdrawalOptions`. */
export type SandboxWithdrawal = {
  /** The deployment, before aztec-relay's `OxideWithdrawer` is deployed for it. */
  tuple: WithdrawalDeployment & { l2Broadcaster: string }
  executorPayout: ExecutorRail
}

/**
 * Everything an oxide-token test needs after `beforeAll`: a wallet with three
 * Schnorr fixture accounts registered, the Nitro/TEE L1 stack deployed and the TEE
 * signer registered, a published token, an opening private balance funded via
 * L1 deposit + a stored unclaimed deposit (consumed on first spend), and a
 * `SpendMetadataResolver` wired against the same fixture keys. See {@link setupOxideTokenSandbox}.
 */
export type OxideTokenSandbox = {
  wallet: ObsidionWalletTest
  node: AztecNode
  contractService: ContractService
  sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  /** All `setupTest` accounts, ordered as returned by `getInitialTestAccountsData`. */
  accounts: BaseAccount[]
  /** Each account's secret key, in the same order. */
  secretKeys: Fr[]
  tokenService: TokenService
  /** A burn to its recipient, as the wallet sends one: DAI through the `MultiStepExecutor`. */
  withdrawal: SandboxWithdrawal
  tokenContract: OxideTokenContract
  /** The TEE signer the wallet signs with, registered for the token's portal. */
  teeSigner: RegisteredTeeSigner
  /** The same TEE's in-process key, bound to the token's portal. */
  localTeeSigner: LocalTeeSigner
  /** The same TEE as an enclave, which answers the requests sealed to its registered key. */
  enclave: EnclaveKeyMaterial
  portalDomain: PortalDomain
  oxideStack: SandboxTeePortalStack
  /** Spend-metadata resolver bound to the Schnorr fixture keys. */
  resolveSpendMetadata: SpendMetadataResolver
  /** Deposit-spend-metadata resolver bound to the Schnorr fixture keys. */
  resolveDepositSpendMetadata: DepositSpendMetadataResolver
  rollupVersion: bigint
  /** Shared secret binding the initial L1 deposit stored for the relayer account. */
  bridgeSharedSecret: Fr
  /** Decimals `tokenService` reports, which the harness funds at. */
  tokenDecimals: number
  /** Re-run L1 deposit + store to top up a private balance mid-spec (consumed on first spend). */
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
  /** Index into `accounts` used as `TokenService.create` holder. Default `2`. */
  holderAccountIndex?: number
  /** Index into `accounts` used as deployer / TEE registrar / initial-fund claimSender. Default `0`. */
  relayerAccountIndex?: number
  /** Human-readable amount to seed the relayer's private balance with via L1 deposit + stored unclaimed deposit. Default `"1000"`. */
  initialFundHuman?: string
  /** The underlying's `name()`, which the token's immutables take. Default `"DAI"`. */
  tokenName?: string
  /** The underlying's `symbol()`, which the token's immutables take. Default `"DAI"`. */
  tokenSymbolOnChain?: string
  /** Forwarded to `setupTest`. Default `false` (matches all current token tests). */
  simulatedSimulations?: boolean
  /** Deploy a real register()-capable AccountRegistry (+ OxideAccountFactory); see {@link RegistrationDeployOpts}. */
  registration?: RegistrationDeployOpts
  /** The portal's deposit bucket; see {@link PortalCapsOpts}. The initial fund draws from it. */
  caps?: PortalCapsOpts
  /** Forwarded to `setupTest`. */
  pxeOptions?: PXECreationOptions
}

/** What a sandbox bring-up leaves on chain and in its services, which the rest of the harness derives from. */
type SandboxCore = {
  setup: Awaited<ReturnType<typeof setupTest>>
  relayerAccount: BaseAccount
  tokenService: TokenService
  enclaveKeys: EnclaveKeys
  unlinked: LocalTeeSigner
  oxideStack: SandboxTeePortalStack
  tokenContract: OxideTokenContract
  tokenDecimals: number
  rollupVersion: bigint
  bridgeSharedSecret: Fr
  broadcaster: AztecAddress
}

/** A {@link SandboxCore} as a snapshot keeps it: its keys and addresses. */
type SandboxRecipe = {
  rollupVersion: bigint
  tokenDecimals: number
  bridgeSharedSecret: Fr
  broadcaster: AztecAddress
  tokenContract: AztecAddress
  enclaveKeys: EnclaveKeysRecipe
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

/** The TEE's signer over `keys`, before it is bound to a portal. */
const unlinkedSigner = (keys: EnclaveKeys) =>
  new LocalTeeSigner(
    keys.signingKey,
    PortalLink.from({
      l1Portal: EthAddress.ZERO,
      l2Token: AztecAddress.ZERO,
      teeRegistry: EthAddress.ZERO,
    }),
    SignatureBudget.create(),
  )

/** Deploys and registers everything live: the PXE's accounts, the L1 stack and its TEE, the L2 token, the initial fund. */
async function buildSandboxCore(opts: OxideTokenSandboxOptions): Promise<SandboxCore> {
  const { initialFundHuman = "1000", tokenName = "DAI", tokenSymbolOnChain = "DAI" } = opts
  const setup = await setupTest(opts.pxeOptions)
  const { wallet, node, contractService } = setup
  const { relayerAccount, holderAccount } = sandboxAccounts(setup, opts)

  const rollupVersion = BigInt((await wallet.node.getNodeInfo()).rollupVersion)
  const tokenService = await TokenService.create(wallet, holderAccount)
  const enclaveKeys = await generateEnclaveKeys()
  const unlinked = unlinkedSigner(enclaveKeys)
  const publisher = publishThrough(tokenService, relayerAccount)
  const oxideStack = await tryDeploySandboxTeePortalStack(node, unlinked, {
    encryptionPublicKey: enclaveKeys.encryptionKeypair.publicKey,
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
    enclaveKeys,
    unlinked,
    oxideStack,
    tokenContract,
    tokenDecimals,
    rollupVersion,
    bridgeSharedSecret,
    broadcaster: broadcaster.address,
  }
}

async function sandboxRecipe(core: SandboxCore): Promise<SandboxRecipe> {
  const { portal, teeRegistry, portalFactory, ...l1Deployment } = core.oxideStack.l1Deployment
  return {
    rollupVersion: core.rollupVersion,
    tokenDecimals: core.tokenDecimals,
    bridgeSharedSecret: core.bridgeSharedSecret,
    broadcaster: core.broadcaster,
    tokenContract: core.tokenContract.address,
    enclaveKeys: await enclaveKeysRecipe(core.enclaveKeys),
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

/** A {@link SandboxCore} over a restored snapshot: its chain and PXE already hold everything the recipe names. */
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

  const enclaveKeys = await restoreEnclaveKeys(recipe.enclaveKeys)
  const unlinked = unlinkedSigner(enclaveKeys)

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
    enclaveKeys,
    unlinked,
    oxideStack,
    tokenContract,
    tokenDecimals: recipe.tokenDecimals,
    rollupVersion: recipe.rollupVersion,
    bridgeSharedSecret: recipe.bridgeSharedSecret,
    broadcaster: recipe.broadcaster,
  }
}

/** The harness over a sandbox core: the TEE link, the spend-metadata resolvers and the top-up. */
async function finishSandbox(core: SandboxCore): Promise<OxideTokenSandbox> {
  const { setup, relayerAccount, tokenService, oxideStack, tokenContract, bridgeSharedSecret } =
    core
  const { wallet, node, contractService, sponsoredFeePaymentMethod, accounts } = setup
  const { localTeeSigner, teeSigner } = linkSandboxTeeSigner(core.unlinked, oxideStack)
  tokenService.setTeeSigner(teeSigner)

  const accountsData = await getInitialTestAccountsData()
  // v5: the wallet's deployed Schnorr account address no longer equals the
  // fixture's canonical `accountData.address`, so key the spend-metadata
  // lookup by the actual account address. `accounts` and `accountsData` are
  // both in `getInitialTestAccountsData()` order, so they align by index.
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
  // Deposit-privacy counterpart of the spend resolver: lazy deposit claims carry the
  // recipient's address preimage + master nullifier hiding key (ObsidionAccounts derive
  // this themselves; Schnorr fixtures bind it from the test account data).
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
      tuple: {
        portal: oxideStack.l1Deployment.tokenPortal,
        token: oxideStack.l1Deployment.testToken,
        l2Token: tokenContract.address.toString(),
        l2Broadcaster: core.broadcaster.toString(),
        feeJar: HARNESS_FEE_BENEFICIARY,
      },
      executorPayout: {
        deployment: {
          executor: {
            id: "fea-multistep-harness",
            address: oxideStack.l1Deployment.multiStepExecutor,
            adapters: {},
          },
          portal: oxideStack.l1Deployment.tokenPortal,
          token: oxideStack.l1Deployment.testToken,
          feeJar: HARNESS_FEE_BENEFICIARY,
        },
        fee: HARNESS_WITHDRAWAL_FEE,
      },
    },
    tokenContract,
    teeSigner,
    localTeeSigner,
    enclave: attestedEnclave(core.enclaveKeys, oxideStack.l1Deployment.fixture.attestationCose),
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

/**
 * One-shot bring-up for oxide-token tests: spins up `setupTest`, deploys the
 * Nitro/TEE L1 stack with its token, registers the TEE signer, and funds the
 * relayer's private balance via L1 deposit + a stored unclaimed deposit.
 *
 * On the light node, files asking for the same options share one bring-up: the first builds it
 * and snapshots the world, the rest restore that snapshot (test/lightnode/snapshots.ts). A stack
 * bound to an existing token or relayer key depends on the file's own chain, so it is built live.
 *
 * Throws if Anvil isn't reachable on `L1_RPC_URL.LOCAL` — every oxide-token test
 * requires the L1 portal, so failing fast here is preferable to letting individual
 * specs ad-hoc null-check `oxideStack`.
 */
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
      return { result: await finishSandbox(core), recipe: await sandboxRecipe(core) }
    },
    restore: async (recipe: SandboxRecipe) => finishSandbox(await restoreSandboxCore(opts, recipe)),
  })
}
