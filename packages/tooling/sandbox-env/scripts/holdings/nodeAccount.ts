/**
 * The CLI account's L2 side of the moves engine. A burn seeds its withdrawal record, as every
 * front's burn does, and pays its fee through the sandbox's SponsoredFPC. A recovery is signed and
 * sent by the account's recovery key, which the sandbox's anvil funds. A vault move's record is a
 * plain withdrawal's: the record has no field for one.
 */
import type { SendInteractionOptions } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { isL1ToL2MessageReady } from "@aztec-labs/aztec.js/messaging"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { toFailure, WalletError } from "@obsidion/core/errors"
import type { ExecutorHolding, OxideBridge, SkyEscrowHolding } from "@obsidion/core/oxide"
import {
  bestEffort,
  conflictingPendingTx,
  deriveSkyEscrowSalts,
  deriveVaultMoveSalts,
  isFailedSubmission,
  l1ExecutorReads,
  skyEscrowExecutors,
  skyEscrowMoveBurns,
  TxInFlightError,
  type BurnRequest,
  type BurnResult,
  type L1Call,
  type MoveBurn,
  type MovesAccount,
  type Store,
  type Withdrawals,
} from "@obsidion/front-core/headless"
import {
  buildBurnReleaseArgs,
  createWithdrawEventSource,
  recoverVaultMoveBurns,
  WithdrawFinalizationError,
  type TxHashCallback,
  type VaultMoveBurn,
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
  /** The deployment's vault holdings: the executors their burns pay. */
  vaults: readonly ExecutorHolding[]
  withdrawals: Pick<Withdrawals, "create" | "apply" | "remove">
  /** The operations with a burn in flight, which the withdrawal tracker leaves to this account. */
  live: Store<ReadonlySet<string>>
  now: () => number
}

export function nodeAccount(deps: NodeAccountDeps): MovesAccount {
  const { opened, sky, vaults, withdrawals, live } = deps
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
    const { escrow, multiStep } = request.withdrawal
    const sky = escrow && "sky" in escrow.memo ? escrow.memo.sky : undefined
    if (!sky && !multiStep) throw new WalletError("invariant", "a move's burn has no route")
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
      ...(escrow?.withdrawalFee ? { withdrawalFee: escrow.withdrawalFee.toString() } : {}),
      tokenSymbol: info.symbol,
      tokenDecimals: info.decimals,
      phase: "submitting",
      startTime: deps.now(),
      deployment: {
        portal: source.portal as Hex,
        l2Token: source.l2Token,
        ...(escrow?.executor ? { executor: escrow.executor } : {}),
      },
      ...(sky && {
        skyMove: {
          direction: request.direction,
          factory: sky.factory,
          recipientCommitment: sky.recipientCommitment,
          recoveryCommitment: sky.recoveryCommitment,
          relayerTip: sky.relayerTip.toString(),
          nonce: sky.nonce,
        },
      }),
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
    // The recovery account submits, so it takes the release's tip.
    sendRelease: async (build) => sendL1(await build(recovery.address)),
    salts: (nonce, rail) =>
      rail === "skyEscrow"
        ? deriveSkyEscrowSalts(secret, nonce)
        : deriveVaultMoveSalts(secret, nonce),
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
      // The PXE reads the token's events only once its contract is registered.
      await (await tokenService(bridge)).getTokenContract()
      const portal = await portalContract(l1, bridge.portal).getPortalDomain()
      const source = createWithdrawEventSource({
        wallet,
        portal,
        accountAddress: account.getAddress().toString(),
        readExecutor,
      })
      const range = { fromBlock: 1, toBlockExclusive: (await source.headBlock()) + 1 }
      if (rail === "skyEscrow") {
        const factories = sky.map((h) => h.escrow.factory as Address)
        return skyEscrowMoveBurns(source, { factories, ...range })
      }
      const { burns, unread } = await recoverVaultMoveBurns({
        wallet,
        portal,
        owner: account.getAddress(),
        executors: vaults.map((h) => h.executor.address as Address),
        ...range,
      })
      return {
        burns: await Promise.all(burns.map((burn) => executorBurn(source, burn))),
        unread: unread.length > 0,
      }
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
          error.reason === "enclave-unavailable"
            ? "move.signerUnreachable"
            : error.reason === "not-yet-finalizable"
            ? "move.notProven"
            : "move.noRecovery"
        throw new WalletError(code, `${txHash}: ${error.reason}`, { cause: error })
      }
    },
  }
}

async function executorBurn(
  source: { blockTimestampMs: (blockNumber: number) => Promise<number | undefined> },
  burn: VaultMoveBurn,
): Promise<MoveBurn<"executor">> {
  const timestampMs = await source.blockTimestampMs(burn.blockNumber)
  if (timestampMs === undefined)
    throw new WalletError("scan.incomplete", `L2 block ${burn.blockNumber} unread`)
  return {
    rail: "executor",
    destination: burn.destination,
    txHash: burn.txHash,
    timestampMs,
    withdrawalId: burn.withdrawalId,
    amount: burn.amount,
    nonce: burn.nonce,
    recipientCommitment: burn.recipientCommitment,
  }
}
