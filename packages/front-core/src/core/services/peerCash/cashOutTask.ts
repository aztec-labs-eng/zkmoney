import type { Address, Hex, PrivateKeyAccount } from "viem"
import { task, type Task } from "../../../engine/runtime"
import type { BridgeInQuote, BridgeInStatus, BridgeTx } from "../crossChain/types"
import type { CctpMessage } from "./circleIris"
import {
  CASH_OUT_TERMINAL,
  type CashOutEvent,
  type CashOutPayout,
  type CashOutRecord,
} from "./cashOutRecord"
import type { CashOuts } from "./cashOuts"
import { WalletError } from "../../../engine/errors"

/** What a Peer order reads as, for the cash-out it holds. */
export interface CashOutOrder {
  sold: bigint
  /** No USDC is left on the order. */
  closed: boolean
  /** Peer would close it now: no buyer holds a live intent. */
  canClose: boolean
}

/** The chains and services a cash-out moves through. */
export interface CashOutPorts {
  account(index: number): PrivateKeyAccount
  /** The L1 tx that released the burn; null once released with no known tx, undefined before. */
  releaseTx(withdrawal: string): Promise<Hex | null | undefined>
  attestation(releaseTx: Hex): Promise<CctpMessage | undefined>
  base: {
    ethBalance(address: Address): Promise<bigint>
    usdcBalance(address: Address): Promise<bigint>
    /** Txs `address` has sent on Base. */
    nonce(address: Address): Promise<number>
    /** Mints `message` on Base from `account`; resolves on its receipt. */
    mint(account: PrivateKeyAccount, message: CctpMessage): Promise<Hex>
    /** Sends `tx` from `account`; resolves on its receipt. */
    send(account: PrivateKeyAccount, tx: BridgeTx): Promise<Hex>
  }
  peer: {
    open(
      account: PrivateKeyAccount,
      amount: bigint,
      payouts: readonly CashOutPayout[],
    ): Promise<{ depositId: string }>
    order(depositId: string): Promise<CashOutOrder>
    /** The orders `owner` opened, newest first. */
    orders(owner: Address): Promise<(CashOutOrder & { depositId: string; listed: bigint })[]>
    /** Withdraws what is left of the order to its account. */
    close(account: PrivateKeyAccount, depositId: string): Promise<void>
  }
  bridgeBack: {
    /** A fresh one-time deposit address of the wallet. */
    depositAddress(): Promise<Address>
    quote(depositor: Address, amount: bigint, recipient: Address): Promise<BridgeInQuote>
    status(originTxHash: Hex): Promise<BridgeInStatus | undefined>
  }
}

/** The one step `record` can take now, run against the ports; undefined while it waits on something outside. */
export async function advanceCashOut(
  record: CashOutRecord,
  ports: CashOutPorts,
): Promise<CashOutEvent | undefined> {
  const account = () => ports.account(record.index)
  const { base, peer, bridgeBack } = ports
  switch (record.phase) {
    case "withdrawing": {
      const tx = await ports.releaseTx(record.withdrawal)
      if (tx === null)
        return { type: "failed", error: "The withdrawal was released, but its L1 tx is unknown" }
      return tx ? { type: "released", tx } : undefined
    }
    case "minting": {
      if ((await base.usdcBalance(record.address)) >= record.minUsdc) return { type: "minted" }
      // The gas lane's ETH pays for the mint; until it lands, nothing can be sent.
      if ((await base.ethBalance(record.address)) === 0n || !record.releaseTx) return undefined
      const message = await ports.attestation(record.releaseTx)
      return message ? { type: "minted", tx: await base.mint(account(), message) } : undefined
    }
    case "listing": {
      const usdc = await base.usdcBalance(record.address)
      if (usdc === 0n) return undefined
      const { depositId } = await peer.open(account(), usdc, record.payouts)
      return { type: "listed", depositId, amount: usdc }
    }
    case "selling": {
      if (!record.depositId) return { type: "failed", error: "The order has no Peer deposit" }
      let order = await peer.order(record.depositId)
      if (record.stopping && !order.closed && order.canClose) {
        await peer.close(account(), record.depositId)
        order = await peer.order(record.depositId)
      }
      if (!order.closed && order.sold === record.sold) return undefined
      return { type: "progress", sold: order.sold, closed: order.closed }
    }
    case "returning": {
      if (record.returnTx) {
        const status = await bridgeBack.status(record.returnTx)
        if (status?.status === "filled") return { type: "returned" }
        if (status?.status === "refunded" || status?.status === "expired")
          return { type: "returnRefunded" }
        return undefined
      }
      const usdc = await base.usdcBalance(record.address)
      if (usdc === 0n) return undefined
      const to = await bridgeBack.depositAddress()
      const quote = await bridgeBack.quote(record.address, usdc, to)
      let tx: Hex | undefined
      for (const call of quote.txs) tx = await base.send(account(), call)
      return tx ? { type: "returnSent", tx, to } : undefined
    }
    default:
      return undefined
  }
}

/**
 * Moves every open cash-out one step per run; a step that throws is retried on the next run. The first run of a
 * session also files the cash-outs of a wallet restored from its secret. `ports` is undefined while the wallet is locked.
 */
export function cashOutTask(store: CashOuts, ports: () => Promise<CashOutPorts | undefined>): Task {
  let recovered = false
  return task("peerCashOuts", {
    needs: {},
    every: 30_000,
    whenHidden: 120_000,
    async run({ signal }) {
      await store.ready
      const live = await ports()
      if (!live) return
      if (!recovered) {
        await recoverCashOuts(store, live, Date.now())
        recovered = true
      }
      for (const record of store.view.get().records) {
        if (signal.aborted) return
        if (CASH_OUT_TERMINAL.includes(record.phase)) continue
        try {
          const event = await advanceCashOut(record, live)
          if (event) await store.apply(record.id, event)
        } catch (err) {
          console.warn(`[peerCash] cash-out ${record.id} could not move on:`, err)
        }
      }
    },
  })
}

/** At most this many derivation indexes are probed past the store's own. */
const MAX_PROBE = 50

async function accountUsed(ports: CashOutPorts, address: Address): Promise<boolean> {
  const [nonce, eth, usdc] = await Promise.all([
    ports.base.nonce(address),
    ports.base.ethBalance(address),
    ports.base.usdcBalance(address),
  ])
  return nonce > 0 || eth > 0n || usdc > 0n
}

/** The first derivation index from the store's own whose Base account has never been used. */
export async function freeCashOutIndex(store: CashOuts, ports: CashOutPorts): Promise<number> {
  const start = store.nextIndex()
  for (let index = start; index < start + MAX_PROBE; index++) {
    if (!(await accountUsed(ports, ports.account(index).address))) return index
  }
  throw new WalletError("unknown", "No unused cash-out account within reach")
}

/**
 * Files a record for every used cash-out account the store does not hold, so a wallet restored from its secret sees
 * its open orders and can bring their USDC home. Stops at the first account that was never used.
 */
export async function recoverCashOuts(
  store: CashOuts,
  ports: CashOutPorts,
  now: number,
): Promise<number> {
  await store.ready
  const held = new Set(store.view.get().records.map((record) => record.index))
  let found = 0
  for (let index = 0; index < MAX_PROBE; index++) {
    const { address } = ports.account(index)
    if (!(await accountUsed(ports, address))) break
    if (held.has(index)) continue
    const [latest] = await ports.peer.orders(address)
    const live = latest && !latest.closed
    await store.create({
      id: address.toLowerCase(),
      index,
      address,
      payouts: [],
      amount: 0n,
      minUsdc: 0n,
      withdrawal: "",
      createdAt: now,
      updatedAt: now,
      ...(live
        ? {
            phase: "selling",
            depositId: latest.depositId,
            listed: latest.listed,
            sold: latest.sold,
          }
        : { phase: "returning" }),
    })
    found++
  }
  return found
}
