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
import { OxidePortalContract } from "@oxide/l1-contracts"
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
  type ContractService,
  type WithdrawalOptions,
  BroadcasterContract,
  DEFAULT_CONTRACTS,
  getBroadcasterArtifact,
  Network,
  OxideTokenContract,
  TokenService,
  predictOxideTokenInstanceWithArtifact,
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
import { setupTest } from "../helper.js"
import { computeStealthRecipientHash } from "../../../src/oxide/token/contentHash.js"
import {
  aztecL1WiringFromNodeInfo,
  deploySandboxOxidePortalStack,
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
      encryptionPublicKey: teeSigner.encryptionPublicKey,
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
    signer: teeSigner,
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

const publishedImmutables = new Map<string, OxideTokenImmutables>()

/** Hands every token service the immutables of the tokens this harness published. */
export function shareSandboxTokenImmutables(
  token: AztecAddress,
  immutables: OxideTokenImmutables,
): void {
  publishedImmutables.set(token.toString(), immutables)
  TokenService.setImmutablesSource(async (address) => {
    const found = publishedImmutables.get(address.toString())
    if (!found) throw new Error(`The sandbox harness published no token ${address}`)
    return found
  })
}

/** Hands every token service the immutables of the shared stack's tokens, read from their L1 portals. */
export function shareStackTokenImmutables(
  client: PublicClient,
  ...tuples: { l2Token: string; portal: string }[]
): void {
  const portals = new Map(
    tuples.map((t) => [AztecAddress.fromStringUnsafe(t.l2Token).toString(), t.portal as Address]),
  )
  TokenService.setImmutablesSource(async (address) => {
    const portal = portals.get(address.toString())
    if (!portal) throw new Error(`The sandbox manifest names no token ${address}`)
    return readOxideTokenImmutables(
      new OxidePortalContract(client as unknown as ViemClient, portal),
    )
  })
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

/**
 * A {@link PublishL2Token} that publishes nothing: the token stays counterfactual at the address its immutables give,
 * and no PXE knows it. `published` reads the unregistered binding.
 */
export function predictWithoutPublishing(
  contractService: ContractService,
  wallet: ObsidionWalletTest,
): { publishL2Token: PublishL2Token; published: () => OxideTokenContract } {
  let token: OxideTokenContract | undefined
  return {
    publishL2Token: async (immutables) => {
      const artifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.oxideToken)
      const { address } = await predictOxideTokenInstanceWithArtifact(artifact, immutables)
      shareSandboxTokenImmutables(address, immutables)
      token = OxideTokenContract.at(address, artifact, wallet)
      return address
    },
    published: () => {
      if (!token) throw new Error("The sandbox L2 token is not predicted")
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
  // runs with the recipient as `from`.
  await params.tokenContract
    .withWallet(wallet)
    .methods.store_deposit(
      new Fr(BigInt(deposit.messageLeafIndex)),
      params.amount,
      params.recipient,
      params.sharedSecretFr,
    )
    .simulate({ from: params.recipient })
  return deposit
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
  withdrawal: WithdrawalOptions
  tokenContract: OxideTokenContract
  /** The TEE signer the wallet signs with, registered for the token's portal. */
  teeSigner: RegisteredTeeSigner
  /** The same TEE's in-process key, bound to the token's portal. */
  localTeeSigner: LocalTeeSigner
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
  /**
   * Leave the token unpublished and unregistered, and skip the initial fund: the caller registers the token from its
   * immutables, then funds it.
   */
  counterfactual?: boolean
  /** The portal's deposit bucket; see {@link PortalCapsOpts}. The initial fund draws from it. */
  caps?: PortalCapsOpts
  /** Forwarded to `setupTest`. */
  pxeOptions?: PXECreationOptions
}

/**
 * One-shot bring-up for oxide-token tests: spins up `setupTest`, deploys the
 * Nitro/TEE L1 stack with its token, registers the TEE signer, and funds the
 * relayer's private balance via L1 deposit + a stored unclaimed deposit.
 *
 * Throws if Anvil isn't reachable on `L1_RPC_URL.LOCAL` — every oxide-token test
 * requires the L1 portal, so failing fast here is preferable to letting individual
 * specs ad-hoc null-check `oxideStack`.
 */
export async function setupOxideTokenSandbox(
  opts: OxideTokenSandboxOptions = {},
): Promise<OxideTokenSandbox> {
  const {
    holderAccountIndex = 2,
    relayerAccountIndex = 0,
    initialFundHuman = "1000",
    tokenName = "DAI",
    tokenSymbolOnChain = "DAI",
  } = opts

  const setup = await setupTest(opts.pxeOptions)
  const { wallet, node, contractService, sponsoredFeePaymentMethod, accounts } = setup
  const relayerAccount = accounts[relayerAccountIndex]
  const holderAccount = accounts[holderAccountIndex]
  if (!relayerAccount || !holderAccount) {
    throw new Error(
      `setupOxideTokenSandbox: setupTest produced ${accounts.length} account(s); ` +
        `need indices ${relayerAccountIndex} (relayer) and ${holderAccountIndex} (holder)`,
    )
  }

  const rollupVersion = BigInt((await wallet.node.getNodeInfo()).rollupVersion)
  const tokenService = await TokenService.create(wallet, holderAccount)
  const unlinked = LocalTeeSigner.random({
    l1Portal: EthAddress.ZERO,
    l2Token: AztecAddress.ZERO,
    teeRegistry: EthAddress.ZERO,
  })
  const publisher = opts.counterfactual
    ? predictWithoutPublishing(contractService, wallet)
    : publishThrough(tokenService, relayerAccount)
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
  const tokenDecimals = opts.counterfactual
    ? oxideStack.l1Deployment.immutables.decimals
    : (await tokenService.fetchTokenInformation()).decimals
  await awaitTeeRegistrationMessage({
    wallet,
    registration: oxideStack.teeRegistration,
    network: Network.SANDBOX,
  })
  const { localTeeSigner, teeSigner } = linkSandboxTeeSigner(unlinked, oxideStack)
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

  const bridgeSharedSecret = Fr.random()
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

  if (!opts.counterfactual) {
    await fundPrivateBalance({ amount: parseUnits(initialFundHuman, tokenDecimals) })
  }

  const broadcasterArtifact = await getBroadcasterArtifact()
  const { contract: broadcaster } = await BroadcasterContract.deploy(
    wallet,
    broadcasterArtifact,
  ).send({
    from: relayerAccount.getAddress(),
    fee: { paymentMethod: sponsoredFeePaymentMethod },
  })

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
        l2Broadcaster: broadcaster.address.toString(),
      },
    },
    tokenContract,
    teeSigner,
    localTeeSigner,
    portalDomain: sandboxPortalDomain(oxideStack, rollupVersion),
    oxideStack,
    resolveSpendMetadata,
    resolveDepositSpendMetadata,
    rollupVersion,
    bridgeSharedSecret,
    tokenDecimals,
    fundPrivateBalance,
  }
}
