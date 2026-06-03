/**
 * Self-funding for the bot via the oxide bridge: L1 `TEEPortal.deposit` →
 * wait for the L1→L2 message → L2 `claim` submitted **from the bot's own PXE**.
 *
 * This mirrors the SDK asserted-token test `l1DepositAndClaimPrivateBalance`
 * (`packages/sdk/test/utils/assertedTokenOxideSandbox.ts`) and the claim shape
 * in `bridge-relayer/src/L2Claimer.ts`. The claim MUST run in the recipient's
 * own PXE — that's where the TEE-attested note is discovered, so
 * `balance_of_private` reflects it and the balance is spendable. (The previous
 * CREATE2/gateway/relayer-sweep path had the *relayer* claim into *its* PXE, so
 * the bot's PXE never saw the note and the balance stayed 0.)
 *
 * The AssertedToken bridge has no `mint`/`mint_to_private` shortcut, so this
 * deposit→claim flow is the only way to fund an oxide private balance.
 */

import {
  createPublicClient,
  createWalletClient,
  defineChain,
  erc20Abi,
  getAddress,
  http,
  parseEventLogs,
  parseUnits,
  type Address,
  type Chain,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry, sepolia } from "viem/chains"

import type { BaseAccount } from "@aztec/aztec.js/account"
import type { Contract } from "@aztec/aztec.js/contracts"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { Fr } from "@aztec/aztec.js/fields"
import { isL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import { GasSettings } from "@aztec/stdlib/gas"
import type { Capsule } from "@aztec/stdlib/tx"

import { computeStealthRecipientHash, mintTestTokens, TEEPortalAbi } from "@obsidion/l1-bridge"
import { buildTeeOperation, Network, sendEmptyTxs, type TeeSigner } from "@obsidion/sdk"
import type { ObsidionWalletBackend } from "@obsidion/sdk/backend"

import type { ResolvedConfig } from "./config.ts"
import { log } from "./log.ts"

const DEFAULT_MESSAGE_WAIT_MS = 300_000
const DEFAULT_BALANCE_WAIT_MS = 60_000
const BALANCE_POLL_MS = 3_000

export interface FundViaBridgeOptions {
  /** The bot's in-process wallet (PXE + node) — the claim runs here. */
  wallet: ObsidionWalletBackend
  /** The bot's account: deposit recipient, claim sender, and batch sender. */
  account: BaseAccount
  /** The deployed AssertedToken bridge contract bound to {@link wallet}. */
  bridgeContract: Contract
  /** TEE signer whose key is in the bridge's `approved_signers`. */
  teeSigner: TeeSigner
  /** Fee payment method for the claim sim/send + sandbox block advancement. */
  feePaymentMethod: FeePaymentMethod
  /** Reads the bot's current private balance (atomic units). */
  getBalance: () => Promise<bigint>
  /** Human-readable target balance, e.g. "100" for 100 USDC. */
  amount: string
  tokenDecimals: number
  config: ResolvedConfig
  messageWaitMs?: number
  balanceWaitMs?: number
}

export interface FundViaBridgeResult {
  funded: boolean
  balance: bigint
  topUpAmount: bigint
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function chainForConfig(config: ResolvedConfig): Chain {
  if (config.l1ChainId === foundry.id) return foundry
  if (config.l1ChainId === sepolia.id) return sepolia
  return defineChain({
    id: config.l1ChainId,
    name: `L1 ${config.l1ChainId}`,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [config.l1RpcUrl] } },
  })
}

/**
 * Ensure the bot's private balance is at least `amount` by depositing the
 * shortfall on L1 and claiming it into the bot's own PXE.
 */
export async function fundViaBridge(opts: FundViaBridgeOptions): Promise<FundViaBridgeResult> {
  const requiredAmount = parseUnits(opts.amount, opts.tokenDecimals)
  if (requiredAmount <= 0n) {
    throw new Error(
      `amount must be at least one atomic unit for ${opts.tokenDecimals} decimals, got "${opts.amount}"`,
    )
  }

  const currentBalance = await opts.getBalance()
  if (currentBalance >= requiredAmount) {
    log.info("bot already funded", {
      balance: currentBalance.toString(),
      required: requiredAmount.toString(),
    })
    return { funded: false, balance: currentBalance, topUpAmount: 0n }
  }

  const topUpAmount = requiredAmount - currentBalance

  if (!opts.config.portalAddress) {
    throw new Error(
      "Cannot self-fund: PORTAL_ADDRESS is not configured. Set it to the deployed L1 TEEPortal " +
        "address (the same value the bridge-relayer uses).",
    )
  }
  if (!opts.config.l1DepositorPrivateKey) {
    throw new Error(
      "Cannot self-fund: no L1 depositor key. Set L1_DEPOSITOR_PRIVATE_KEY (or pre-fund the bot).",
    )
  }

  const portalAddress = getAddress(opts.config.portalAddress)
  const chain = chainForConfig(opts.config)
  const depositor = privateKeyToAccount(opts.config.l1DepositorPrivateKey)
  const publicClient = createPublicClient({ chain, transport: http(opts.config.l1RpcUrl) })
  const walletClient = createWalletClient({
    account: depositor,
    chain,
    transport: http(opts.config.l1RpcUrl),
  })

  // The token to deposit is the portal's underlying ERC20.
  const underlying = getAddress(
    (await publicClient.readContract({
      address: portalAddress,
      abi: TEEPortalAbi,
      functionName: "UNDERLYING",
    })) as Address,
  )

  // Stealth recipient hash binds (sharedSecret, recipient, portal, chainId);
  // the bridge recomputes it in-circuit during `claim`, so the shared secret
  // never goes on L1 in the clear.
  const recipient = opts.account.getAddress()
  const sharedSecret = Fr.random()
  const recipientHashHex = computeStealthRecipientHash(
    sharedSecret.toBigInt(),
    recipient,
    portalAddress,
    BigInt(opts.config.l1ChainId),
  ) as `0x${string}`

  // -- L1: ensure liquidity, approve the portal, deposit -----------------------
  const l1Balance = (await publicClient.readContract({
    address: underlying,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [depositor.address],
  })) as bigint
  if (l1Balance < topUpAmount) {
    if (opts.config.network === Network.SANDBOX) {
      log.info("minting test tokens to L1 depositor", {
        token: underlying,
        depositor: depositor.address,
        amount: topUpAmount.toString(),
      })
      await mintTestTokens(walletClient, publicClient, underlying, depositor.address, topUpAmount)
    } else {
      throw new Error(
        `L1 depositor ${depositor.address} holds ${l1Balance} of ${underlying}, needs ${topUpAmount}. ` +
          `Cannot mint outside sandbox — pre-fund the depositor.`,
      )
    }
  }

  const approveHash = await walletClient.writeContract({
    address: underlying,
    abi: erc20Abi,
    functionName: "approve",
    args: [portalAddress, topUpAmount],
  })
  await publicClient.waitForTransactionReceipt({ hash: approveHash })

  log.info("depositing to TEEPortal", {
    portal: portalAddress,
    token: underlying,
    amount: topUpAmount.toString(),
    recipient: recipient.toString(),
  })
  const depositHash = await walletClient.writeContract({
    address: portalAddress,
    abi: TEEPortalAbi,
    functionName: "deposit",
    args: [recipientHashHex, topUpAmount, "0x"],
  })
  const depositReceipt = await publicClient.waitForTransactionReceipt({ hash: depositHash })

  const depositLogs = parseEventLogs({
    abi: TEEPortalAbi,
    logs: depositReceipt.logs,
    eventName: "Deposit",
  })
  if (depositLogs.length === 0) {
    throw new Error(
      "TEEPortal.deposit produced no Deposit event — deposit may have had zero balance",
    )
  }
  const depositEvent = depositLogs[0] as unknown as {
    args: { amount: bigint; recipientHash: `0x${string}`; key: `0x${string}`; index: bigint }
  }
  const messageKey = Fr.fromString(depositEvent.args.key)
  const messageLeafIndex = BigInt(depositEvent.args.index)
  log.info("L1 deposit confirmed", {
    depositTxHash: depositHash,
    messageKey: messageKey.toString(),
    messageLeafIndex: messageLeafIndex.toString(),
  })

  // -- Wait for the L1→L2 message to be consumable -----------------------------
  // On sandbox blocks only advance when txs land, so push empty txs (the
  // relayer's L2Claimer does the same in `waitForMessageConsumable`).
  const isSandbox = opts.config.network === Network.SANDBOX
  const messageDeadline = Date.now() + (opts.messageWaitMs ?? DEFAULT_MESSAGE_WAIT_MS)
  let messageReady = await isL1ToL2MessageReady(opts.wallet.node, messageKey)
  while (!messageReady && Date.now() < messageDeadline) {
    if (isSandbox) {
      await sendEmptyTxs(opts.wallet, opts.account, 2, opts.feePaymentMethod)
    } else {
      await sleep(10_000)
    }
    messageReady = await isL1ToL2MessageReady(opts.wallet.node, messageKey)
  }
  if (!messageReady) {
    throw new Error(
      `Timed out waiting for L1→L2 message ${messageKey.toString()} (deposit ${depositHash}) to become consumable`,
    )
  }
  log.info("L1→L2 message consumable; claiming on L2", { messageKey: messageKey.toString() })

  // -- L2: claim into the bot's own PXE ---------------------------------------
  const bridge = opts.bridgeContract
  const { batchCall, sendOpts } = await buildTeeOperation(
    { wallet: opts.wallet, node: opts.wallet.node, paymentMethod: opts.feePaymentMethod },
    recipient,
    {
      tokenContract: bridge,
      signer: opts.teeSigner,
      operations: [
        {
          kind: "claim",
          recipient,
          amount: topUpAmount,
          sharedSecret,
          messageLeafIndex,
          messageKey,
        },
      ],
      // `op` is inferred as the oxide `Operation` union (not barrel-exported),
      // so narrow on `kind` before reading the claim fields — mirrors L2Claimer.
      buildOperationCall: (op, capsules: Capsule[]) => {
        if (op.kind !== "claim") {
          throw new Error(`[fundViaBridge] unexpected operation kind '${op.kind}'`)
        }
        return bridge.methods
          .claim!(op.recipient, op.amount, op.sharedSecret, new Fr(op.messageLeafIndex))
          .with({ capsules })
      },
    },
  )

  const gasSettings = GasSettings.fallback({
    maxFeesPerGas: await opts.wallet.node.getCurrentMinFees(),
  })
  const { receipt } = await batchCall.send({
    from: recipient,
    ...sendOpts,
    fee: { ...sendOpts.fee!, gasSettings },
  })
  log.info("L2 claim landed", { txHash: receipt.txHash.toString() })

  // -- Confirm the note is now spendable in this PXE --------------------------
  const balanceDeadline = Date.now() + (opts.balanceWaitMs ?? DEFAULT_BALANCE_WAIT_MS)
  let balance = await opts.getBalance()
  while (balance < requiredAmount && Date.now() < balanceDeadline) {
    await sleep(BALANCE_POLL_MS)
    balance = await opts.getBalance()
  }
  if (balance < requiredAmount) {
    throw new Error(
      `Claim for ${recipient.toString()} landed (tx ${receipt.txHash.toString()}) but balance is ` +
        `${balance} < required ${requiredAmount}. The note was minted but this PXE hasn't surfaced ` +
        `it — check the TEE signer is in the bridge's approved_signers.`,
    )
  }

  log.info("bridge funding complete", {
    balance: balance.toString(),
    topUpAmount: topUpAmount.toString(),
  })
  return { funded: true, balance, topUpAmount }
}
