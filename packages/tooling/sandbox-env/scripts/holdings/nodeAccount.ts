/**
 * The CLI account's L2 side of the moves engine. A burn seeds its withdrawal record, as every
 * front's burn does, and pays its fee through the sandbox's SponsoredFPC. A recovery is signed and
 * sent by the account's recovery key, which the sandbox's anvil funds.
 */
import type { SendInteractionOptions } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { isL1ToL2MessageReady } from "@aztec-labs/aztec.js/messaging"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { toFailure, WalletError } from "@obsidion/core/errors"
import type { OxideBridge, SkyEscrowHolding } from "@obsidion/core/oxide"
import {
  bestEffort,
  conflictingPendingTx,
  deriveSkyEscrowSalts,
  isFailedSubmission,
  l1ExecutorReads,
  skyEscrowExecutors,
  skyEscrowMoveBurns,
  TxInFlightError,
  type BurnRequest,
  type BurnResult,
  type L1Call,
  type MovesAccount,
  type Store,
  type Withdrawals,
} from "@obsidion/front-core/headless"
import {
  buildBurnReleaseArgs,
  createWithdrawEventSource,
  WithdrawFinalizationError,
  type TxHashCallback,
} from "@obsidion/sdk"
import {
  createTestClient,
  createWalletClient,
  formatUnits,
  http,
  parseEther,
  type Address,
  type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { portalContract, type OpenedAccount } from "./account.js"

export interface NodeAccountDeps {
  opened: OpenedAccount
  /** The deployment's Sky holdings: the factories and executors the account's burns name. */
  sky: readonly SkyEscrowHolding[]
  withdrawals: Pick<Withdrawals, "create" | "apply" | "remove">
  /** The operations with a burn in flight, which the withdrawal tracker leaves to this account. */
  live: Store<ReadonlySet<string>>
  now: () => number
}

export function nodeAccount(deps: NodeAccountDeps): MovesAccount {
  const { opened, sky, withdrawals, live } = deps
  const { account, wallet, l1, stored, tokenService } = opened
  const secret = Fr.fromString(stored.masterSecret)
  const recovery = privateKeyToAccount(stored.recoveryKey)
  const readExecutor = skyEscrowExecutors(l1ExecutorReads(l1), sky)
  const own = (operationId: string, on: boolean) => {
    if (live.get().has(operationId) === on) return
    const next = new Set(live.get())
    if (on) next.add(operationId)
    else next.delete(operationId)
    live.set(next)
  }

  const burn = async (request: BurnRequest, signal?: AbortSignal): Promise<BurnResult> => {
    const { source, amount, withdrawalLocalId: localId, operationId } = request
    const { escrow } = request.withdrawal
    if (!escrow || !("sky" in escrow.memo))
      throw new WalletError("invariant", "a Sky move's burn has no escrow")
    const memo = escrow.memo.sky
    const token = await tokenService(source)
    if ((await token.getBalance()) < amount) throw new WalletError("move.overspent")
    token.setTeeSigner(await connectSigner(source))
    const info = await token.fetchTokenInformation()
    await withdrawals.create({
      localId,
      operationId,
      networkId: wallet.networkId,
      recipient: request.target,
      recipientProvenance: "saved-recipient",
      amount: formatUnits(amount, info.decimals),
      rawAmount: amount.toString(),
      relayerTip: request.releaseTip.toString(),
      ...(escrow.withdrawalFee ? { withdrawalFee: escrow.withdrawalFee.toString() } : {}),
      tokenSymbol: info.symbol,
      tokenDecimals: info.decimals,
      phase: "submitting",
      startTime: deps.now(),
      deployment: {
        portal: source.portal as Hex,
        l2Token: source.l2Token,
        ...(escrow.executor ? { executor: escrow.executor } : {}),
      },
      skyMove: {
        direction: request.direction,
        factory: memo.factory,
        recipientCommitment: memo.recipientCommitment,
        recoveryCommitment: memo.recoveryCommitment,
        relayerTip: memo.relayerTip.toString(),
        nonce: memo.nonce,
      },
    })
    let stamped: string | undefined
    own(operationId, true)
    try {
      // Only here: past the proof the burn is away, and an abort would erase a real move.
      if (signal?.aborted) throw new WalletError("aborted", "the burn's signal aborted")
      // The wallet awaits `onTxHash` before the node takes the tx; a token send passes its send
      // options on to it.
      const sendOptions: SendInteractionOptions & { onTxHash: TxHashCallback } = {
        from: account.getAddress(),
        fee: { paymentMethod: opened.paymentMethod },
        onTxHash: async (hash) => {
          const fields = { phase: "submitting" as const, l2TxHash: hash as Hex }
          await withdrawals.apply(localId, { type: "patch", fields })
          stamped = hash
        },
      }
      const sent = await token.exitToL1Private(
        EthAddress.fromString(request.target),
        amount.toString(),
        {
          userAccount: account,
          useRawAmount: true,
          proverTip: 0n,
          operationId,
          resolveSpendMetadata: await account.makeSpendMetadataResolver(),
          sendOptions,
          withdrawal: { tuple: source.tuple, l1, ...request.withdrawal },
        },
      )
      const { txHash, blockNumber } = await sent.txPromise
      if (blockNumber === undefined) throw new TxInFlightError(txHash, "burn sent, not yet mined")
      await withdrawals.apply(localId, { type: "mined", l2TxHash: txHash, blockNumber })
      return { txHash, blockNumber }
    } catch (error) {
      if (error instanceof TxInFlightError) throw error
      // No hash saved, or the node refused the burn for a tx it holds: this one never went out.
      if (!stamped || conflictingPendingTx(error)) {
        await bestEffort("unknown", withdrawals.remove(localId))
        throw error
      }
      // A burn whose hash is saved may be on the node; only a receipt says it failed.
      const receipt = await bestEffort(
        "unknown",
        wallet.node.getTxReceipt(TxHash.fromString(stamped)),
      )
      if (!receipt || !isFailedSubmission(receipt)) throw new TxInFlightError(stamped, error)
      const fields = { phase: "failed" as const, failure: toFailure(error, "withdrawal.failed") }
      await bestEffort("unknown", withdrawals.apply(localId, { type: "patch", fields }))
      throw error
    } finally {
      own(operationId, false)
    }
  }

  const transport = http(opened.l1RpcUrl)
  const anvil = createTestClient({ mode: "anvil", chain: foundry, transport })
  const sender = createWalletClient({ account: recovery, chain: foundry, transport })
  const sendL1 = async (call: L1Call): Promise<Hex> => {
    // The recovery key holds nothing of its own: anvil gives it the gas.
    await anvil.setBalance({ address: recovery.address, value: parseEther("1") })
    const hash = await sender.sendTransaction({ to: call.to, data: call.data })
    const receipt = await l1.waitForTransactionReceipt({ hash })
    if (receipt.status !== "success") throw new WalletError("tx.failed", `${hash} reverted`)
    return hash
  }
  const connectSigner = async (bridge: OxideBridge) => {
    try {
      return await opened.teeSigner(bridge)
    } catch (cause) {
      throw new WalletError("move.signerUnreachable", bridge.l2Token, { cause })
    }
  }

  return {
    address: account.getAddress(),
    recoveryAccount: recovery.address,
    recovery: {
      sign: (digest) => recovery.signMessage({ message: { raw: digest } }),
      send: sendL1,
    },
    runRoute: sendL1,
    salts: (nonce, rail) => {
      if (rail !== "skyEscrow") throw new WalletError("invariant", `no salts for rail ${rail}`)
      return deriveSkyEscrowSalts(secret, nonce)
    },
    balance: async (bridge: OxideBridge) => (await tokenService(bridge)).getBalance(),
    burn,
    messageReady: (messageKey) => isL1ToL2MessageReady(wallet.node, Fr.fromHexString(messageKey)),
    async claim(bridge, deposit, signal) {
      signal?.throwIfAborted()
      await (
        await tokenService(bridge)
      ).ensureSweptDeposit({
        inboxIndex: deposit.inboxIndex,
        amount: deposit.amount,
        recipient: account.getAddress(),
        sharedSecretSalt: deposit.secret,
      })
    },
    async moveBurns(bridge, rail) {
      if (rail !== "skyEscrow") return { burns: [], unread: false }
      // The PXE reads the token's events only once its contract is registered.
      await (await tokenService(bridge)).getTokenContract()
      const source = createWithdrawEventSource({
        wallet,
        portal: await portalContract(l1, bridge.portal).getPortalDomain(),
        accountAddress: account.getAddress().toString(),
        readExecutor,
      })
      const factories = sky.map((h) => h.escrow.factory as Address)
      const head = await source.headBlock()
      return skyEscrowMoveBurns(source, { factories, fromBlock: 1, toBlockExclusive: head + 1 })
    },
    async releaseArgs({ txHash, source, executor }, tipRecipient) {
      await (await tokenService(source)).getTokenContract()
      const [portal, signer] = await Promise.all([
        portalContract(l1, source.portal).getPortalDomain(),
        connectSigner(source),
      ])
      try {
        return await buildBurnReleaseArgs(
          { node: wallet.node, wallet, signer, portal, executor, l1 },
          { burnTxHash: txHash as Hex, owner: account.getAddress(), tipRecipient },
        )
      } catch (error) {
        if (!(error instanceof WithdrawFinalizationError)) throw error
        const code =
          error.reason === "enclave-unavailable" ? "move.signerUnreachable" : "move.noRecovery"
        throw new WalletError(code, `${txHash}: ${error.reason}`, { cause: error })
      }
    },
  }
}
