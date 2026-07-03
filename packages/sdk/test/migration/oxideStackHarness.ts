/**
 * Shared bring-up for the phase-2 (exit-and-reclaim) migration specs. This file is
 * source-compatible with BOTH trees — the current one and the v4 (alpha) worktree the
 * wrapper copies it into — because `test/utils/assertedTokenOxideSandbox.ts` and every
 * import below are identical on both branches.
 *
 * Differences from the sandbox helpers it mirrors:
 *  - the L1 relayer/deployer key is a parameter (anvil acct0 is the harness sequencers'
 *    publisher; sharing its nonce space silently drops txs — report §8), and
 *  - the deposit variant does NOT mint: the v5 reclaim must deposit the exact ERC20
 *    balance recovered by the v4 frozen-notes exit, from the exit recipient's wallet.
 */
import type { BaseAccount } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import type { AztecNode } from "@aztec/aztec.js/node"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { isL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { deployBridgeContractsWithRealNitro } from "@obsidion/l1-bridge"
import { L1_RPC_URL } from "@obsidion/core/constants"
import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import { TEEPortalContract } from "@oxide/l1-contracts"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { deposit as l1Deposit } from "@oxide/oxide-client/l1_operations.js"
import { getContract, createPublicClient, createWalletClient, http } from "viem"
import type { Address, Hex, PublicClient, WalletClient } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"

import {
  type AssertedTokenContract,
  ContractService,
  CONTRACT_SERVICE_VERSION,
  NodeContractServiceStorage,
  Network,
  getSponsoredFPCInstance,
} from "../../src/index.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { sendEmptyTxs } from "../../src/utils/helper.js"
import { SANDBOX_URL } from "../utils/constants.js"
import type { SandboxTeePortalStack } from "../utils/assertedTokenOxideSandbox.js"

/** Anvil acct3 — dedicated L1 deployer/relayer for migration specs (acct0 belongs to the sequencers). */
export const MIGRATION_RELAYER_KEY =
  "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6" as const
/** Anvil acct4 — the frozen-notes exit's L1 recipient; its key funds the v5 re-deposit. */
export const EXIT_RECIPIENT_KEY =
  "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a" as const
export const EXIT_RECIPIENT_ADDRESS = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65" as const

const MESSAGE_WAIT_MS = 300_000

export const erc20Abi = [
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
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
] as const

/** setupTest minus genesis schnorr accounts (the harness funds but never deploys them). */
export async function setupHarnessWallet(opts: {
  proverEnabled: boolean
  dataDirectory?: string
}): Promise<{ node: AztecNode; wallet: ObsidionWalletTest; contractService: ContractService }> {
  const node = createAztecNodeClient(SANDBOX_URL)
  const wallet = await ObsidionWalletTest.create(node, {
    proverEnabled: opts.proverEnabled,
    ...(opts.dataDirectory ? { dataDirectory: opts.dataDirectory } : {}),
  })

  ContractService.resetInstance()
  const contractService = ContractService.getInstance(
    new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, Network.SANDBOX),
    wallet.node,
    wallet.pxe,
    Network.SANDBOX,
    { useHardcodedArtifact: true, useLocalArtifactForToken: true },
    "",
  )

  await wallet.pxe.registerContract({
    instance: await getSponsoredFPCInstance(),
    artifact: SponsoredFPCContractArtifact,
  })

  return { node, wallet, contractService }
}

/**
 * `tryDeploySandboxTeePortalStack` with the relayer key parameterized and (on trees whose
 * `deployBridgeContractsWithRealNitro` supports it) an existing underlying ERC20 reused
 * instead of a fresh MockERC20 deploy.
 */
export async function deployHarnessTeePortalStack(
  node: AztecNode,
  teeSigner: LocalTeeSigner,
  relayerPrivateKey: Hex,
  existingTestToken?: Address,
): Promise<SandboxTeePortalStack> {
  const httpUrl = L1_RPC_URL.LOCAL
  const nodeInfo = await node.getNodeInfo()
  const l1Addrs = nodeInfo.l1ContractAddresses

  const publicClient = createPublicClient({ chain: foundry, transport: http(httpUrl) })
  const relayerWallet = createWalletClient({
    account: privateKeyToAccount(relayerPrivateKey),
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
      relayerPrivateKey,
      l1Chain: foundry,
      l1RpcUrl: httpUrl,
      l1ChainTimestampMillis: Number(l1Block.timestamp) * 1000,
      // Ignored by trees whose deploy helper predates the option (v4/alpha).
      existingTestToken,
    } as any,
  )

  return { l1Deployment, publicClient, relayerWallet }
}

/**
 * Deposit `amount` of the underlying ERC20 already held by `depositorKey`'s account (no
 * mint), then make it privately spendable on L2 via the rebased-oxide constrained-delivery
 * flow: `l1Ops.deposit` (computes the current recipient-hash format) → wait for the L1→L2
 * message → `store_unclaimed_deposit` (PXE-side simulate, no tx — the balance materializes
 * immediately; the on-chain claim is consumed lazily by the next spend through `submit`).
 *
 * ch/v5-only: the alpha-pinned oxide still uses the old `submit({kind:"claim"})` path,
 * which the v4 seed reaches through its own tree's `l1DepositAndClaimPrivateBalance`.
 */
export async function depositExistingAndClaim(params: {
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
  depositorKey: Hex
}): Promise<void> {
  const { oxideStack, wallet, feePaymentMethod, claimSender } = params
  const portalAddr = oxideStack.l1Deployment.tokenPortal as Address

  const { publicClient } = oxideStack
  const depositorWallet = createWalletClient({
    account: privateKeyToAccount(params.depositorKey),
    chain: foundry,
    transport: http(L1_RPC_URL.LOCAL),
  })

  const erc20 = getContract({
    address: oxideStack.l1Deployment.testToken,
    abi: erc20Abi,
    client: { public: publicClient, wallet: depositorWallet },
  })
  const approveHash = await erc20.write.approve([portalAddr, params.amount], {
    account: depositorWallet.account!,
    chain: depositorWallet.chain,
  })
  await publicClient.waitForTransactionReceipt({ hash: approveHash })

  const depositorPortal = new TEEPortalContract(
    createExtendedL1Client([L1_RPC_URL.LOCAL], params.depositorKey, foundry) as any,
    portalAddr,
  )
  const { event } = await l1Deposit(
    depositorPortal,
    { recipient: params.recipient, amount: params.amount, messageSecret: params.sharedSecretFr },
    { waitForReceipt: true },
  )
  if (!event) {
    throw new Error("depositExistingAndClaim: Deposit event missing from L1 receipt")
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
      `depositExistingAndClaim: timed out waiting for L1→L2 message ${event.messageKey.toString()}`,
    )
  }

  const bridge = params.tokenContract.withWallet(wallet)
  await (bridge.methods as any)
    .store_unclaimed_deposit(new Fr(event.leafIndex), params.amount, params.recipient, {
      message_secret: params.sharedSecretFr,
    })
    .simulate({ from: params.recipient })
}

/** ERC20 balance via the stack's public client. */
export async function erc20BalanceOf(
  publicClient: PublicClient,
  token: Address,
  owner: Address,
): Promise<bigint> {
  return (await publicClient.readContract({
    address: token,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [owner],
  })) as bigint
}
