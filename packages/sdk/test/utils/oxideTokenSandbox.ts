/**
 * Oxide-token tests that drive oxide DA (TEE-attested transfers / withdraws) require the
 * TEE Grumpkin pubkey to appear in L2 `approved_signers` (`consume_signer_registration`),
 * otherwise note discovery rejects the operation's notes and `balance_of_private` stays 0.
 *
 * This helper drives the L1 Nitro portal deploy + `registerTeeSigner` choreography
 * (see `./tee/registerTeeSigner.ts`), trimmed for token-only tests.
 */

import type { BaseAccount } from "@aztec/aztec.js/account"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee/testing"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { EthAddress as TeeEthAddress } from "@aztec/foundation/eth-address"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { L1_CHAIN_ID, L1_RPC_URL, tokenDecimalsForNetwork } from "@obsidion/core/constants"
import type { FrozenDepositDescriptor } from "@obsidion/core/types"
import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import { buildSpendMetadata } from "@oxide/oxide-client/spend_metadata.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import { deriveKeys } from "@aztec/stdlib/keys"
import type { DepositSpendMetadataResolver } from "../../src/oxide/index.js"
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
  readPortalWithdrawalState,
  TokenService,
} from "../../src/index.js"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { waitForSandboxL1ToL2Message } from "../../src/utils/helper.js"
import type { ITEESigner } from "./tee/ITEESigner.js"
import { registerTeeSigner, registerTeeSignerOnL1 } from "./tee/registerTeeSigner.js"
import { generateTestAttestation } from "./tee/gen_test_attestation.js"
import { setupTest } from "./helper.js"
import { computeStealthRecipientHash } from "../../src/oxide/contentHash.js"
import {
  aztecL1WiringFromNodeInfo,
  deploySandboxOxidePortalStack,
  initializePortal,
  mintTestTokens,
  type PortalCapsOpts,
  type RegistrationDeployOpts,
} from "./tee/oxidePortalHarness.js"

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
}

export async function tryDeploySandboxTeePortalStack(
  node: AztecNode,
  teeSigner: LocalTeeSigner,
  registration?: RegistrationDeployOpts,
  caps?: PortalCapsOpts,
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

  const publicClient = createPublicClient({ chain: foundry, transport: http(httpUrl) })
  const relayerPrivateKey = sharedStack()
    ? (process.env.E2E_L1_PRIVATE_KEY as Hex)
    : generatePrivateKey()
  if (!sharedStack())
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
      registration,
      caps,
    },
  )

  return { l1Deployment, publicClient, relayerWallet, relayerPrivateKey }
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
 * Lock underlying on L1 (`TEEPortal.deposit`) for `recipient`. Returns the deposit's public refund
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
  feePaymentMethod: FeePaymentMethod
  claimSender: BaseAccount
  recipient: AztecAddress
  amount: bigint
  sharedSecretFr: Fr
  l1ChainId: bigint
  teeSigner: LocalTeeSigner
  tokenContract: OxideTokenContract
  /** Admin API of `wallet`'s node, when it is not the default sandbox node. */
  adminUrl?: string
}): Promise<FrozenDepositDescriptor> {
  const { wallet, feePaymentMethod, claimSender } = params
  const deposit = await l1PortalDeposit(params)

  await waitForSandboxL1ToL2Message(wallet, claimSender, Fr.fromString(deposit.messageKey), {
    timeoutSeconds: MESSAGE_WAIT_SECONDS,
    feePaymentMethod,
    adminUrl: params.adminUrl,
  })

  // The Deposit capsule is written under the recipient's scope, so the store simulation
  // runs with the recipient as `from` (claimSender only advances blocks for the L1->L2 message above).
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

export async function initializePortalAndRegisterTeeForOxideToken(params: {
  teeSigner: LocalTeeSigner
  oxideStack: SandboxTeePortalStack
  l2BridgeAddress: AztecAddress
  wallet: ObsidionWalletTest
  relayerAccount: BaseAccount
  feePaymentMethod: FeePaymentMethod
  bridgeArtifact: ContractArtifact
}): Promise<void> {
  const { oxideStack, l2BridgeAddress } = params
  await initializePortal(
    oxideStack.relayerWallet as WalletClient,
    oxideStack.publicClient as PublicClient,
    oxideStack.l1Deployment.tokenPortal,
    l2BridgeAddress,
  )

  const extendedL1Client = createExtendedL1Client(
    [SANDBOX_L1_RPC],
    oxideStack.relayerPrivateKey,
    foundry,
  )

  await registerTeeSigner({
    signer: params.teeSigner as unknown as ITEESigner,
    portal: oxideStack.l1Deployment.portal,
    fixture: oxideStack.l1Deployment.fixture,
    nitroValidatorAddress: oxideStack.l1Deployment.nitroValidatorAddress,
    l2BridgeAddress,
    bridgeArtifact: params.bridgeArtifact,
    wallet: params.wallet as never,
    relayerAccount: params.relayerAccount,
    l1Client: extendedL1Client,
    network: Network.SANDBOX,
    feePaymentMethod: params.feePaymentMethod,
  })
}

/**
 * Everything an oxide-token test needs after `beforeAll`: a wallet with three
 * Schnorr fixture accounts registered, the Nitro/TEE L1 stack deployed and the TEE
 * signer registered on L2, a deployed token, an opening private balance funded via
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
  tokenService: TokenService
  withdrawal: WithdrawalOptions
  tokenContract: OxideTokenContract
  /** TEE signer already `withPortalContext`-ed against the deployed token. */
  teeSigner: LocalTeeSigner
  oxideStack: SandboxTeePortalStack
  /** Spend-metadata resolver bound to the Schnorr fixture keys. */
  resolveSpendMetadata: SpendMetadataResolver
  /** Deposit-spend-metadata resolver bound to the Schnorr fixture keys. */
  resolveDepositSpendMetadata: DepositSpendMetadataResolver
  rollupVersion: bigint
  /** Shared secret binding the initial L1 deposit stored for the relayer account. */
  bridgeSharedSecret: Fr
  /** Decimals the token was deployed with (also reflected in `tokenService`). */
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
  /** Index into `accounts` used as `TokenService.create` holder. Default `2`. */
  holderAccountIndex?: number
  /** Index into `accounts` used as deployer / TEE registrar / initial-fund claimSender. Default `0`. */
  relayerAccountIndex?: number
  /** Human-readable amount to seed the relayer's private balance with via L1 deposit + stored unclaimed deposit. Default `"1000"`. */
  initialFundHuman?: string
  /**
   * On-chain `name()` value passed to `deployToken`. Default `"BOLD"`.
   *
   * Deliberately NOT the wallet's display symbol: TokenService reports its own identity and
   * never reads this view, and `token.sandbox.test.ts` asserts the two differ. Renaming it would turn
   * that check back into a coincidence.
   */
  tokenName?: string
  /** On-chain `symbol()` value passed to `deployToken`. Default `"BOLD"` — see `tokenName`. */
  tokenSymbolOnChain?: string
  /** Forwarded to `setupTest`. Default `false` (matches all current token tests). */
  simulatedSimulations?: boolean
  /** Deploy a real register()-capable AccountRegistry (+ OxideAccountFactory); see {@link RegistrationDeployOpts}. */
  registration?: RegistrationDeployOpts
  /** The portal's deposit bucket; see {@link PortalCapsOpts}. The initial fund draws from it. */
  caps?: PortalCapsOpts
}

/**
 * One-shot bring-up for oxide-token tests: spins up `setupTest`, deploys the
 * Nitro/TEE L1 stack, deploys the token, registers the TEE signer on L2, and funds the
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
    tokenName = "BOLD",
    tokenSymbolOnChain = "BOLD",
  } = opts

  const setup = await setupTest()
  const { wallet, node, contractService, sponsoredFeePaymentMethod, accounts } = setup
  // TokenService reads decimals from the network (`tokenDecimalsForNetwork`), not
  // the on-chain token view, so deploy + fund at that same value. Any other value
  // mis-scales every balance in this harness by 10^(networkDecimals - n).
  const tokenDecimals = tokenDecimalsForNetwork(contractService.getNetwork())
  const relayerAccount = accounts[relayerAccountIndex]
  const holderAccount = accounts[holderAccountIndex]
  if (!relayerAccount || !holderAccount) {
    throw new Error(
      `setupOxideTokenSandbox: setupTest produced ${accounts.length} account(s); ` +
        `need indices ${relayerAccountIndex} (relayer) and ${holderAccountIndex} (holder)`,
    )
  }

  const rollupVersion = BigInt((await wallet.node.getNodeInfo()).rollupVersion)
  let teeSigner = await LocalTeeSigner.random({
    l1Portal: TeeEthAddress.ZERO,
    l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
    l2Portal: AztecAddress.ZERO,
    rollupVersion,
  })

  const oxideStack = await tryDeploySandboxTeePortalStack(
    node,
    teeSigner,
    opts.registration,
    opts.caps,
  )
  if (!oxideStack) {
    throw new Error(
      "Oxide-token tests require Anvil on L1 (same host as `aztec start --local-network`). " +
        "Could not reach L1 RPC — need TEEPortal deploy + registerTeeSigner + L1 deposit → stored unclaimed deposit funding.",
    )
  }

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

  const tokenService = await TokenService.create(wallet, holderAccount, undefined, teeSigner)
  const portalEth = EthAddress.fromString(oxideStack.l1Deployment.tokenPortal)
  const tokenContract = await tokenService.deployToken(
    portalEth,
    tokenName,
    tokenSymbolOnChain,
    tokenDecimals,
    { deployerAccount: relayerAccount },
  )

  teeSigner = teeSigner.withPortalContext({
    l1Portal: TeeEthAddress.fromString(oxideStack.l1Deployment.tokenPortal),
    l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
    l2Portal: tokenContract.address,
    rollupVersion,
  })
  tokenService.setTeeSigner(teeSigner)

  await contractService.setContractAddress(DEFAULT_CONTRACTS.oxideToken, tokenContract.address)

  const bridgeArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.oxideToken)
  await initializePortalAndRegisterTeeForOxideToken({
    teeSigner,
    oxideStack,
    l2BridgeAddress: tokenContract.address,
    wallet,
    relayerAccount,
    feePaymentMethod: sponsoredFeePaymentMethod,
    bridgeArtifact,
  })

  const bridgeSharedSecret = Fr.random()
  const fundPrivateBalance: OxideTokenSandbox["fundPrivateBalance"] = ({
    amount,
    recipient,
    claimSender,
    sharedSecret,
  }) => {
    const sender = claimSender ?? relayerAccount
    return l1DepositAndClaimPrivateBalance({
      oxideStack,
      wallet,
      feePaymentMethod: sponsoredFeePaymentMethod,
      claimSender: sender,
      recipient: recipient ?? sender.getAddress(),
      amount,
      sharedSecretFr: sharedSecret ?? bridgeSharedSecret,
      l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
      teeSigner,
      tokenContract,
    })
  }

  await fundPrivateBalance({ amount: parseUnits(initialFundHuman, tokenDecimals) })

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
    tokenService,
    withdrawal: {
      tuple: {
        portal: oxideStack.l1Deployment.tokenPortal,
        token: oxideStack.l1Deployment.testToken,
        l2Token: tokenContract.address.toString(),
        plainWithdrawalExecutor: oxideStack.l1Deployment.plainWithdrawalExecutor,
        l2Broadcaster: broadcaster.address.toString(),
      },
      portal: await readPortalWithdrawalState(
        oxideStack.publicClient,
        oxideStack.l1Deployment.tokenPortal,
      ),
    },
    tokenContract,
    teeSigner,
    oxideStack,
    resolveSpendMetadata,
    resolveDepositSpendMetadata,
    rollupVersion,
    bridgeSharedSecret,
    tokenDecimals,
    fundPrivateBalance,
  }
}

/**
 * A second enclave the L1 portal knows but the token has not approved: registered through the same
 * cert chain as the fleet's first enclave, with the L2 `consume_signer_registration` step left out.
 * Signing with it reproduces the prod incident shape the wallet-side approval gate must refuse.
 */
export async function registerUnapprovedTeeSigner(
  sandbox: Pick<OxideTokenSandbox, "oxideStack" | "tokenContract" | "rollupVersion">,
): Promise<LocalTeeSigner> {
  const { oxideStack, tokenContract, rollupVersion } = sandbox
  const signer = LocalTeeSigner.random({
    l1Portal: TeeEthAddress.fromString(oxideStack.l1Deployment.tokenPortal),
    l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
    l2Portal: tokenContract.address,
    rollupVersion,
  })
  const l1Block = await oxideStack.publicClient.getBlock()
  const fixture = generateTestAttestation({
    chain: oxideStack.l1Deployment.fixture.chain,
    pubKeyX: signer.publicKey.x,
    pubKeyY: signer.publicKey.y,
    encPubKeyX: signer.encryptionPublicKey.x,
    encPubKeyY: signer.encryptionPublicKey.y,
    timestampMillis: Math.max(Number(l1Block.timestamp), Math.ceil(Date.now() / 1000)) * 1000,
  })
  await registerTeeSignerOnL1({
    signer: signer as unknown as ITEESigner,
    portal: oxideStack.l1Deployment.portal,
    fixture,
    l1Client: createExtendedL1Client([SANDBOX_L1_RPC], oxideStack.relayerPrivateKey, foundry),
    network: Network.SANDBOX,
  })
  return signer
}
