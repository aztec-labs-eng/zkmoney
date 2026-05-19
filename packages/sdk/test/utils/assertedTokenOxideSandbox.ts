/**
 * Asserted token tests that use {@link submit} / oxide DA require the TEE Grumpkin
 * pubkey to appear in L2 `approved_signers` (`consume_signer_registration`), otherwise
 * note discovery rejects minted notes and `balance_of_private` stays 0.
 *
 * This helper mirrors the L1 Nitro portal deploy + `registerTeeSigner` choreography from
 * `packages/backend/bridge-relayer/test/create2flow.test.ts`, trimmed for token-only tests.
 */

import type { BaseAccount } from "@aztec/aztec.js/account"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee/testing"
import { isL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import type { TxReceipt } from "@aztec/stdlib/tx"
import { EthAddress as TeeEthAddress } from "@aztec/foundation/eth-address"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import {
  computeStealthRecipientHash,
  deployBridgeContractsWithRealNitro,
  initializePortal,
  mintTestTokens,
} from "@obsidion/l1-bridge"
import { L1_CHAIN_ID, L1_RPC_URL } from "@obsidion/core/constants"
import { LocalTeeSigner } from "@oxide/tee/signer.js"
import { submit } from "@oxide/oxide-client/l2_operations.js"
import { buildSpendMetadata } from "@oxide/oxide-client/spend_metadata.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import { parseUnits } from "viem"
import { getContract, createPublicClient, createWalletClient, http, nonceManager, publicActions } from "viem"
import type { Address, Hex, PublicClient, WalletClient } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"

import {
  type AssertedTokenContract,
  type ContractName,
  type ContractService,
  DEFAULT_CONTRACTS,
  Network,
  TokenService,
} from "../../src/index.js"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { sendEmptyTxs } from "../../src/utils/helper.js"
import type { ITEESigner } from "../../../backend/bridge-relayer/src/tee/ITEESigner.js"
import { registerTeeSigner } from "../../../backend/bridge-relayer/src/tee/registerTeeSigner.js"
import { setupTest } from "./helper.js"

/** Anvil account #0 — matches bridge-relayer oxide sandbox tests. */
export const OXIDE_SANDBOX_RELAYER_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const

export type SandboxTeePortalStack = {
  l1Deployment: Awaited<ReturnType<typeof deployBridgeContractsWithRealNitro>>
  publicClient: PublicClient
  relayerWallet: WalletClient
}

export async function tryDeploySandboxTeePortalStack(
  node: AztecNode,
  teeSigner: LocalTeeSigner,
): Promise<SandboxTeePortalStack | null> {
  const httpUrl = L1_RPC_URL.LOCAL
  try {
    const probe = createPublicClient({ chain: foundry, transport: http(httpUrl) })
    await probe.getChainId()
  } catch {
    return null
  }

  const nodeInfo = await node.getNodeInfo()
  const l1Addrs = nodeInfo.l1ContractAddresses

  const publicClient = createPublicClient({ chain: foundry, transport: http(httpUrl) })
  // Shared nonceManager: every wallet client built from this account in this test run
  // (the relayer here, the internal extendedClient inside deployBridgeContractsWithRealNitro,
  // and the one in initializePortalAndRegisterTeeForAssertedToken) reuses the same nonce
  // store, so back-to-back txs can't collide on stale `getTransactionCount` reads against
  // anvil between mining and the next call.
  const relayerAccount = privateKeyToAccount(OXIDE_SANDBOX_RELAYER_PRIVATE_KEY, { nonceManager })
  const relayerWallet = createWalletClient({
    account: relayerAccount,
    chain: foundry,
    transport: http(httpUrl),
  })

  const l1Block = await publicClient.getBlock()
  const l1Deployment = await deployBridgeContractsWithRealNitro(
    relayerWallet,
    publicClient,
    {
      registry: l1Addrs.registryAddress.toString() as Hex,
      rollup: l1Addrs.rollupAddress.toString() as Hex,
      inbox: l1Addrs.inboxAddress.toString() as Hex,
      outbox: l1Addrs.outboxAddress.toString() as Hex,
      rollupVersion: BigInt(nodeInfo.rollupVersion),
    },
    {
      pubKeyX: teeSigner.publicKey.x,
      pubKeyY: teeSigner.publicKey.y,
      ethAddress: teeSigner.ethAddress,
      encryptionPublicKey: teeSigner.encryptionPublicKey,
    },
    {
      relayerPrivateKey: OXIDE_SANDBOX_RELAYER_PRIVATE_KEY,
      l1Chain: foundry,
      l1RpcUrl: httpUrl,
      l1ChainTimestampMillis: Number(l1Block.timestamp) * 1000,
    },
  )

  return { l1Deployment, publicClient, relayerWallet }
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

const MESSAGE_WAIT_MS = 300_000

/**
 * Lock underlying on L1 (`TEEPortal.deposit`) and pull bridged liquidity on L2 via oxide
 * `submit({ kind: "claim", ... })` — production parity vs minter-only `mint_to_private`.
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
  tokenContract: AssertedTokenContract
}): Promise<TxReceipt> {
  const { oxideStack, wallet, feePaymentMethod, claimSender } = params
  const portalAddr = params.oxideStack.l1Deployment.tokenPortal as Address
  const recipientHashHex = computeStealthRecipientHash(
    params.sharedSecretFr.toBigInt(),
    params.recipient,
    portalAddr,
    params.l1ChainId,
  )
  const recipientHashFr = Fr.fromHexString(recipientHashHex)

  const { relayerWallet, publicClient, l1Deployment } = oxideStack
  const relayerAddr = relayerWallet.account?.address
  if (!relayerAddr) {
    throw new Error("l1DepositAndClaimPrivateBalance: relayer wallet has no account")
  }

  await mintTestTokens(relayerWallet, publicClient, l1Deployment.testToken, relayerAddr, params.amount)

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

  const { event } = await l1Deployment.portal.deposit(
    recipientHashFr,
    params.amount,
    Buffer.alloc(0),
    { waitForReceipt: true },
  )
  if (!event) {
    throw new Error("l1DepositAndClaimPrivateBalance: Deposit event missing from L1 receipt")
  }

  const deadline = Date.now() + MESSAGE_WAIT_MS
  while (Date.now() < deadline) {
    await sendEmptyTxs(wallet, claimSender, 2, feePaymentMethod)
    if (await isL1ToL2MessageReady(wallet.node, event.messageKey)) {
      break
    }
  }
  if (!(await isL1ToL2MessageReady(wallet.node, event.messageKey))) {
    throw new Error(
      `l1DepositAndClaimPrivateBalance: timed out waiting for L1→L2 message ${event.messageKey.toString()}`,
    )
  }

  const bridge = params.tokenContract.withWallet(wallet)
  const { receipt } = await submit(
    {
      wallet,
      node: wallet.node,
      paymentMethod: feePaymentMethod as SponsoredFeePaymentMethod | undefined,
    },
    claimSender.getAddress(),
    {
      contract: bridge,
      signer: params.teeSigner,
      operations: [
        {
          kind: "claim",
          recipient: params.recipient,
          amount: params.amount,
          sharedSecret: params.sharedSecretFr,
          messageLeafIndex: event.leafIndex,
          messageKey: event.messageKey,
        },
      ],
    },
  )

  return receipt
}

export async function initializePortalAndRegisterTeeForAssertedToken(params: {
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

  // Reuse oxideStack.relayerWallet (built with the shared nonceManager in
  // tryDeploySandboxTeePortalStack) instead of spinning up a fresh extendedL1Client
  // from the raw private key — a second account would have an independent nonce
  // store and could collide with the portal-wrapper's client between mining and
  // the next `getTransactionCount` read.
  const extendedL1Client = oxideStack.relayerWallet.extend(publicActions)

  await registerTeeSigner({
    signer: params.teeSigner as unknown as ITEESigner,
    portal: oxideStack.l1Deployment.portal,
    fixture: oxideStack.l1Deployment.fixture,
    nitroValidatorAddress: oxideStack.l1Deployment.nitroValidatorAddress,
    l2BridgeAddress,
    bridgeArtifact: params.bridgeArtifact,
    wallet: params.wallet as never,
    relayerAccount: params.relayerAccount,
    l1Client: extendedL1Client as never,
    network: Network.SANDBOX,
    feePaymentMethod: params.feePaymentMethod,
  })
}

/**
 * Everything an asserted-token oxide test needs after `beforeAll`: a wallet with three
 * Schnorr fixture accounts registered, the Nitro/TEE L1 stack deployed and the TEE
 * signer registered on L2, a deployed token, an opening private balance funded via
 * L1 deposit + L2 claim, and a `SpendMetadataResolver` wired against the same fixture
 * keys. See {@link setupAssertedTokenSandbox}.
 */
export type AssertedTokenSandbox = {
  wallet: ObsidionWalletTest
  node: AztecNode
  contractService: ContractService
  sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  /** All `setupTest` accounts, ordered as returned by `getInitialTestAccountsData`. */
  accounts: BaseAccount[]
  tokenService: TokenService
  tokenContract: AssertedTokenContract
  /** TEE signer already `withBridgeContext`-ed against the deployed token. */
  teeSigner: LocalTeeSigner
  oxideStack: SandboxTeePortalStack
  /** Spend-metadata resolver bound to the Schnorr fixture keys. */
  resolveSpendMetadata: SpendMetadataResolver
  rollupVersion: bigint
  /** Shared secret used for the initial L1→L2 claim into the relayer account. */
  bridgeSharedSecret: Fr
  /** Decimals the token was deployed with (also reflected in `tokenService`). */
  tokenDecimals: number
  /** Re-run L1 deposit + L2 claim to top up a private balance mid-spec. */
  fundPrivateBalance(params: {
    amount: bigint
    recipient?: AztecAddress
    claimSender?: BaseAccount
    sharedSecret?: Fr
  }): Promise<TxReceipt>
}

export type AssertedTokenSandboxOptions = {
  /** Index into `accounts` used as `TokenService.create` holder. Default `2`. */
  holderAccountIndex?: number
  /** Index into `accounts` used as deployer / TEE registrar / initial-fund claimSender. Default `0`. */
  relayerAccountIndex?: number
  /** Human-readable amount to seed the relayer's private balance with via L1 deposit + L2 claim. Default `"1000"`. */
  initialFundHuman?: string
  /** Token metadata-table key (also the `ContractService` slot the bridge address is bound to). Default `"DAI"`. */
  tokenSymbol?: ContractName
  /** On-chain `name()` value passed to `deployToken`. Default `"Dai Stablecoin"`. */
  tokenName?: string
  /** On-chain `symbol()` value passed to `deployToken`. Default `"DAI"`. */
  tokenSymbolOnChain?: string
  /** Decimals passed to `deployToken`. Default `9`. */
  tokenDecimals?: number
  /** Forwarded to `setupTest`. Default `false` (matches all current token tests). */
  simulatedSimulations?: boolean
}

/**
 * One-shot bring-up for asserted-token oxide tests: spins up `setupTest`, deploys the
 * Nitro/TEE L1 stack, deploys the token, registers the TEE signer on L2, and funds the
 * relayer's private balance via L1 deposit + L2 claim.
 *
 * Throws if Anvil isn't reachable on `L1_RPC_URL.LOCAL` — every asserted-token oxide
 * test requires the L1 portal, so failing fast here is preferable to letting individual
 * specs ad-hoc null-check `oxideStack`.
 */
export async function setupAssertedTokenSandbox(
  opts: AssertedTokenSandboxOptions = {},
): Promise<AssertedTokenSandbox> {
  const {
    holderAccountIndex = 2,
    relayerAccountIndex = 0,
    initialFundHuman = "1000",
    tokenSymbol = "DAI" as ContractName,
    tokenName = "Dai Stablecoin",
    tokenSymbolOnChain = "DAI",
    tokenDecimals = 9,
    simulatedSimulations = false,
  } = opts

  const setup = await setupTest(simulatedSimulations)
  const { wallet, node, contractService, sponsoredFeePaymentMethod, accounts } = setup
  const relayerAccount = accounts[relayerAccountIndex]
  const holderAccount = accounts[holderAccountIndex]
  if (!relayerAccount || !holderAccount) {
    throw new Error(
      `setupAssertedTokenSandbox: setupTest produced ${accounts.length} account(s); ` +
        `need indices ${relayerAccountIndex} (relayer) and ${holderAccountIndex} (holder)`,
    )
  }

  const rollupVersion = BigInt((await wallet.node.getNodeInfo()).rollupVersion)
  let teeSigner = await LocalTeeSigner.random({
    l1Portal: TeeEthAddress.ZERO,
    l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
    l2Bridge: AztecAddress.ZERO,
    rollupVersion,
  })

  const oxideStack = await tryDeploySandboxTeePortalStack(node, teeSigner)
  if (!oxideStack) {
    throw new Error(
      "Asserted-token oxide tests require Anvil on L1 (same host as `aztec start --local-network`). " +
        "Could not reach L1 RPC — need TEEPortal deploy + registerTeeSigner + L1 deposit → L2 claim funding.",
    )
  }

  const accountsData = await getInitialTestAccountsData()
  const resolveSpendMetadata: SpendMetadataResolver = async (nullified) => {
    const accountData = accountsData.find((account) => account.address.equals(nullified.owner))
    if (!accountData) {
      throw new Error(`No test account data for nullified note owner ${nullified.owner}`)
    }
    return buildSpendMetadata({
      secret: accountData.secret,
      salt: accountData.salt,
      signingKey: accountData.signingKey,
      creationTxHash: nullified.creationTxHash,
    })
  }

  const tokenService = await TokenService.create(wallet, holderAccount, tokenSymbol, undefined, teeSigner)
  const portalEth = EthAddress.fromString(oxideStack.l1Deployment.tokenPortal)
  const tokenContract = await tokenService.deployToken(
    portalEth,
    tokenName,
    tokenSymbolOnChain,
    tokenDecimals,
    relayerAccount.getAddress(),
    relayerAccount.getAddress(),
    { deployerAccount: relayerAccount },
  )

  teeSigner = teeSigner.withBridgeContext({
    l1Portal: TeeEthAddress.fromString(oxideStack.l1Deployment.tokenPortal),
    l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
    l2Bridge: tokenContract.address,
    rollupVersion,
  })
  tokenService.setTeeSigner(teeSigner)

  await contractService.setContractAddress(DEFAULT_CONTRACTS.assertedToken, tokenContract.address)

  const bridgeArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.assertedToken)
  await initializePortalAndRegisterTeeForAssertedToken({
    teeSigner,
    oxideStack,
    l2BridgeAddress: tokenContract.address,
    wallet,
    relayerAccount,
    feePaymentMethod: sponsoredFeePaymentMethod,
    bridgeArtifact,
  })

  const bridgeSharedSecret = Fr.random()
  const fundPrivateBalance: AssertedTokenSandbox["fundPrivateBalance"] = ({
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

  return {
    wallet,
    node,
    contractService,
    sponsoredFeePaymentMethod,
    accounts,
    tokenService,
    tokenContract,
    teeSigner,
    oxideStack,
    resolveSpendMetadata,
    rollupVersion,
    bridgeSharedSecret,
    tokenDecimals,
    fundPrivateBalance,
  }
}
