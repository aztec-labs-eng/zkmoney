/**
 * RegistrationDriver — the single leased task that drives every accepted onboarding op to
 * completion off the in-flight journal (Phase B, plan §U8). It is the ONLY submitter of
 * bundler-EOA transactions, so the EOA has exactly one nonce user across processes.
 *
 * Per row it: submits (deploy immediately; a bundle waits for the account's code, moving R4
 * ordering server-side), watches for the mined send, re-prices a work send — or a pending cancel —
 * at bumped fees (RBF, clamped at the gas caps) once it stalls past `replaceAfterSec` so a base-fee
 * spike can't strand the shared EOA nonce, and at `drive_until` cancels the L1 nonce with a bumped
 * self-transfer so a stuck op never wedges the stream. Every L1 send is journaled
 * (sign → journal the send record → broadcast) BEFORE broadcast, so a crash mid-send loses
 * nothing and boot reconciliation rebroadcasts (or, if the journaled fees fell below the floor,
 * same-nonce-replaces) exactly what was in flight.
 *
 * All chain interaction is behind `DriverL1` so the state machine is testable against fakes; the
 * viem-backed implementation lives in the wiring layer. `chain wins on any disagreement`: terminal
 * state is decided by receipts / code, never by the journal alone.
 */

import type { Address, Hex } from "viem"
import type { PackedUserOperation } from "@oxide/l1-contracts"

import type { DriverLease } from "../../db/advisoryLock.js"
import type { InflightRow, PgInflightStore, SendRecord } from "../../stores/PgInflightStore.js"
import { toPackedUserOp } from "../userOp.js"

export interface Fees {
  maxFeePerGas: bigint
  maxPriorityFeePerGas: bigint
}

export interface SignedTx {
  txHash: Hex
  rawTx: Hex
  fees: Fees
}

/** Everything the driver needs from L1 — abstracted so the state machine drives against fakes. */
export interface DriverL1 {
  /** The competitive L1-tx fee floor (bundler pricing; see U2). */
  currentFloor(): Promise<Fees>
  /** `getTransactionCount(bundlerEOA, "pending")` — the next free nonce, accounting for the mempool. */
  pendingNonce(): Promise<number>
  getCode(account: Address): Promise<Hex>
  /** Mined receipt for a tx, or null if not mined yet. `success` is the tx-level status. */
  receipt(txHash: Hex): Promise<{ success: boolean } | null>
  /** For a mined bundle work tx: did the userOp itself execute (matched `UserOperationEvent.success`)? */
  userOpSucceeded(txHash: Hex, userOpHash: Hex): Promise<boolean>
  signDeploy(nonce: number, fees: Fees, bootstrap: Address): Promise<SignedTx>
  signBundle(nonce: number, fees: Fees, packedOp: PackedUserOperation): Promise<SignedTx>
  /** A self-transfer at `nonce` — the same-nonce cancel that frees the stream. */
  signCancel(nonce: number, fees: Fees): Promise<SignedTx>
  broadcast(rawTx: Hex): Promise<void>
}

/**
 * The node executed the op and it reverted — the op itself is bad (bad signature, failed
 * validation), not a transient RPC problem. Retrying can only reproduce it, so the driver closes
 * the row instead of spinning until its deadline.
 */
export class OpRejectedError extends Error {
  constructor(readonly cause: unknown) {
    super("op rejected on-chain during gas estimation")
    this.name = "OpRejectedError"
  }
}

/**
 * The cost ceiling, as the driver sees it. While it reads false the driver neither opens a new send
 * nor bumps an existing one — an already-mempooled tx simply waits out the spike. `drive_until` still
 * bounds every row, so a war that outlasts a grant ends in the ordinary expiry path.
 */
export interface DriverGasGate {
  isUnderCeiling(): Promise<boolean>
}

export interface DriverConfig {
  /** RBF / replacement bump on BOTH fee fields, percent (RBF minimum is +10). */
  bumpPct: number
  /** Never bid above these — every bump clamps here, matching the floor's own gas-cap bound. */
  feeCaps: Fees
  /** A submitted work send or a pending cancel unmined this long is re-priced (RBF); also throttles the loop. */
  replaceAfterSec: number
}

const maxBig = (a: bigint, b: bigint): bigint => (a > b ? a : b)

/** A node accepts a same-nonce replacement only when BOTH fee fields rise ≥10% (geth's priceBump). */
const isValidReplacement = (bumped: Fees, prior: Fees): boolean =>
  bumped.maxFeePerGas * 100n >= prior.maxFeePerGas * 110n &&
  bumped.maxPriorityFeePerGas * 100n >= prior.maxPriorityFeePerGas * 110n

/** The journaled op, converted back from its JSON-safe wire shape into bigint-bearing fields. */
function packedOpOf(row: InflightRow): PackedUserOperation {
  return toPackedUserOp(row.packedOp as never)
}

/**
 * True when the op carries an ERC-4337 `initCode` — it creates its own account, so the EntryPoint
 * deploys and executes in one tx and there is no separate deploy to wait on.
 */
function isSelfCreating(row: InflightRow): boolean {
  const initCode = (row.packedOp as { initCode?: string } | null)?.initCode
  return !!initCode && initCode !== "0x"
}

export class RegistrationDriver {
  private nextNonce = 0
  private running = false

  constructor(
    private readonly store: PgInflightStore,
    private readonly lease: DriverLease,
    private readonly l1: DriverL1,
    private readonly config: DriverConfig,
    private readonly now: () => number = () => Math.floor(Date.now() / 1000),
    private readonly gasGate: DriverGasGate | null = null,
  ) {}

  /** False while the base fee is over the ceiling: hold, don't spend. */
  private async gasPermits(): Promise<boolean> {
    return this.gasGate ? this.gasGate.isUnderCeiling() : true
  }

  /**
   * Boot reconciliation: rebroadcast every open submitted row's latest send (idempotent, same
   * hash), or — if its journaled fees fell below the current floor while the process was down —
   * sign a same-nonce replacement. A blind rebroadcast of a stale underpriced tx would
   * head-of-line-block the nonce stream. Run once behind the lease before steady driving.
   *
   * Every row is swept independently. A row that throws must not abort the sweep: the caller
   * cannot distinguish "one row is unreconcilable" from "this task cannot drive", and a row that
   * reproduces its own failure would otherwise disable the submitter on every restart.
   */
  async reconcile(): Promise<void> {
    if (this.lease.lost) return
    const floor = await this.l1.currentFloor()
    for (const row of await this.store.loadOpen()) {
      if (this.lease.lost) return
      await this.reconcileRow(row, floor).catch((err) =>
        console.error(`[driver] reconcile skipped row ${row.id}:`, err),
      )
    }
  }

  private async reconcileRow(row: InflightRow, floor: Fees): Promise<void> {
    if (row.status !== "submitted" && row.status !== "cancelling") return
    const last = row.sendRecords.at(-1)
    if (!last || last.rawTx === null) return
    // Chain before fees. A send that mined while the process was down makes this row terminal, and
    // its nonce is spent: estimating a replacement would revert and broadcasting one would be
    // rejected outright. driveRow owns the per-kind terminal classification.
    if ((await this.minedReason(row)) !== null) return this.driveRow(row)
    const priorFees: Fees = { maxFeePerGas: BigInt(last.maxFeePerGas), maxPriorityFeePerGas: BigInt(last.maxPriorityFeePerGas) }
    const atOrAboveFloor =
      priorFees.maxFeePerGas >= floor.maxFeePerGas && priorFees.maxPriorityFeePerGas >= floor.maxPriorityFeePerGas
    // At/above the floor a plain rebroadcast suffices. Below it, replace — unless the bump is
    // pinned at the gas cap and can't clear the node's ≥10% bar, in which case the existing (still
    // best-available) tx just rides.
    if (atOrAboveFloor) {
      await this.l1.broadcast(last.rawTx).catch(() => undefined)
      return
    }
    const bumped = await this.bumpFees(priorFees)
    if (isValidReplacement(bumped, priorFees)) {
      await this.resend(row, bumped, row.status === "cancelling" ? "cancel" : "replacement")
    } else {
      await this.l1.broadcast(last.rawTx).catch(() => undefined)
    }
  }

  /**
   * One pass over every open row. Guarded against re-entry — one leased submitter, one tick at a
   * time — and it NEVER rejects: this runs on an interval, where an escaping rejection is unhandled
   * and takes the process down. The per-row work is already isolated, but the journal read and the
   * nonce read that precede it are just as capable of failing on a transient RPC timeout, and a
   * dropped tick costs nothing because the next one re-drives every open row.
   */
  async driveOnce(): Promise<void> {
    if (this.running || this.lease.lost) return
    this.running = true
    try {
      const rows = await this.store.loadOpen()
      this.nextNonce = await this.l1.pendingNonce()
      for (const row of rows) {
        if (this.lease.lost) return
        // A row that throws (transient RPC) retries next tick; it must not stall the others.
        await this.driveRow(row).catch(() => undefined)
      }
    } catch (err) {
      console.error("[driver] tick failed; retrying next interval", err)
    } finally {
      this.running = false
    }
  }

  private async driveRow(row: InflightRow): Promise<void> {
    if (row.kind === "deploy") return this.driveDeploy(row)
    if (row.kind === "bundle") return this.driveBundle(row)
    return this.driveNonceCancel(row)
  }

  private async driveDeploy(row: InflightRow): Promise<void> {
    const account = row.account as Address
    // Chain wins: a deployed account (via any send) is terminal, whatever the journal says.
    if ((await this.l1.getCode(account)) !== "0x") return void (await this.store.close(row.id, "mined"))

    if (row.status === "accepted") return this.submitFirst(row, "deploy")

    // submitted / cancelling and still no code — did the cancel land on this nonce?
    if ((await this.minedReason(row)) === "cancel") return void (await this.store.close(row.id, "expired"))
    if (row.status === "cancelling") return this.replaceIfStale(row, "cancel")
    if (this.now() >= row.driveUntil) return this.cancel(row)
    return this.replaceIfStale(row, "replacement")
  }

  private async driveBundle(row: InflightRow): Promise<void> {
    const account = row.account as Address

    if (row.status === "accepted" || row.status === "waiting_deploy") {
      // A self-creating op brings its own account, so it never waits. Only a non-batched op has to
      // hold until a separate deploy lands, or the EntryPoint rejects it with AA20.
      if (!isSelfCreating(row) && (await this.l1.getCode(account)) === "0x") {
        // Hold (the deploy row drives independently). The bundle has no L1 nonce yet, so an expiry
        // just closes it; there is nothing to cancel.
        if (this.now() >= row.driveUntil) return void (await this.store.close(row.id, "expired"))
        if (row.status === "accepted") await this.store.transition(row.id, { from: "accepted", to: "waiting_deploy" })
        return
      }
      return this.submitFirst(row, "bundle")
    }

    // submitted / cancelling — classify by which send mined (same nonce ⇒ at most one).
    const outcome = await this.bundleOutcome(row)
    if (outcome === "mined") return void (await this.store.close(row.id, "mined"))
    if (outcome === "failed") return void (await this.store.close(row.id, "failed"))
    if (outcome === "expired") return void (await this.store.close(row.id, "expired"))
    if (row.status === "cancelling") return this.replaceIfStale(row, "cancel")
    if (this.now() >= row.driveUntil) return this.cancel(row)
    return this.replaceIfStale(row, "replacement")
  }

  private async driveNonceCancel(row: InflightRow): Promise<void> {
    if (row.status === "accepted") {
      // Submit the self-transfer at the orphan nonce. No prior fees are known, so start at the floor;
      // if the node rejects it as underpriced, the next tick bumps against this send.
      return this.submitCancelSend(row, await this.l1.currentFloor())
    }
    if ((await this.minedReason(row)) !== null) return void (await this.store.close(row.id, "expired"))
    return this.replaceIfStale(row, "cancel")
  }

  // ── submit / resend primitives (sign → journal the send → broadcast) ────────────────────────

  private async submitFirst(row: InflightRow, kind: "deploy" | "bundle"): Promise<void> {
    if (this.lease.lost) return
    // Opening a send is new spend: hold the row until the base fee comes back under the ceiling.
    if (!(await this.gasPermits())) return
    const fees = await this.l1.currentFloor()
    const nonce = this.nextNonce++
    let signed: SignedTx
    try {
      signed =
        kind === "deploy"
          ? await this.l1.signDeploy(nonce, fees, row.bootstrap as Address)
          : await this.l1.signBundle(nonce, fees, packedOpOf(row))
    } catch (err) {
      // A rejected op can never succeed on retry, and it consumed no nonce — close it so the
      // caller learns now instead of waiting out the drive window.
      if (err instanceof OpRejectedError) {
        this.nextNonce -= 1
        await this.store.close(row.id, "failed")
        return
      }
      throw err
    }
    const journaled = await this.store.appendSend(row.id, {
      expectedStatus: row.status,
      send: this.record(signed, "original"),
      newStatus: "submitted",
      l1Nonce: BigInt(nonce),
    })
    if (!journaled || this.lease.lost) return // superseded or lease lost → never broadcast
    await this.l1.broadcast(signed.rawTx)
  }

  /** At `drive_until`: same-nonce bumped self-transfer to free the stream; row → cancelling. */
  private async cancel(row: InflightRow): Promise<void> {
    if (row.l1Nonce === null) return void (await this.store.close(row.id, "expired")) // never submitted — nothing to cancel
    await this.submitCancelSend(row, await this.bumpFees(this.latestFees(row)))
  }

  private async submitCancelSend(row: InflightRow, fees: Fees): Promise<void> {
    if (this.lease.lost) return
    const signed = await this.l1.signCancel(Number(row.l1Nonce), fees)
    const journaled = await this.store.appendSend(row.id, {
      expectedStatus: row.status,
      send: this.record(signed, "cancel"),
      newStatus: "cancelling",
    })
    if (!journaled || this.lease.lost) return
    await this.l1.broadcast(signed.rawTx)
  }

  /** Same-nonce re-sign at `fees` (already bumped by the caller): boot reconcile's floor-replace and the steady-state RBF share it. */
  private async resend(row: InflightRow, fees: Fees, reason: "replacement" | "cancel"): Promise<void> {
    if (this.lease.lost) return
    // Bumping a work tx bids MORE for the same op, so it holds with the ceiling. A cancel never
    // does: it is a 21k self-transfer whose whole job is to free the shared nonce, and holding it
    // would leave the stream wedged for every later op until the spike passed.
    if (reason === "replacement" && !(await this.gasPermits())) return
    const nonce = Number(row.l1Nonce)
    const signed =
      reason === "cancel"
        ? await this.l1.signCancel(nonce, fees)
        : row.kind === "deploy"
          ? await this.l1.signDeploy(nonce, fees, row.bootstrap as Address)
          : await this.l1.signBundle(nonce, fees, packedOpOf(row))
    const journaled = await this.store.appendSend(row.id, {
      expectedStatus: row.status,
      send: this.record(signed, reason),
      l1Nonce: BigInt(nonce),
    })
    if (!journaled || this.lease.lost) return
    await this.l1.broadcast(signed.rawTx)
  }

  /**
   * A submitted work send or a pending cancel that hasn't mined within `replaceAfterSec` is re-priced
   * at bumped fees (RBF): a base-fee spike would otherwise strand a work tx until `drive_until`, and a
   * stuck cancel would wedge the shared EOA nonce for every later op. Throttled to one replacement per
   * window (the fresh send resets it). At the gas cap the bump can't clear the node's ≥10% bar, so the
   * pending tx just rides (boot reconcile rebroadcasts one that was dropped).
   */
  private async replaceIfStale(row: InflightRow, reason: "replacement" | "cancel"): Promise<void> {
    if (this.lease.lost) return
    const last = row.sendRecords.at(-1)
    if (!last || last.rawTx === null) return
    if (this.now() - last.sentAt < this.config.replaceAfterSec) return
    const prior: Fees = { maxFeePerGas: BigInt(last.maxFeePerGas), maxPriorityFeePerGas: BigInt(last.maxPriorityFeePerGas) }
    const bumped = await this.bumpFees(prior)
    if (isValidReplacement(bumped, prior)) await this.resend(row, bumped, reason)
  }

  // ── terminal classification + fee helpers ───────────────────────────────────────────────────

  /** The reason of whichever recorded send mined (same nonce ⇒ at most one), or null if none has. */
  private async minedReason(row: InflightRow): Promise<SendRecord["reason"] | null> {
    for (const s of row.sendRecords) {
      if (await this.l1.receipt(s.txHash)) return s.reason
    }
    return null
  }

  private async bundleOutcome(row: InflightRow): Promise<"mined" | "failed" | "expired" | null> {
    for (const s of row.sendRecords) {
      const r = await this.l1.receipt(s.txHash)
      if (!r) continue
      if (s.reason === "cancel") return "expired"
      if (!r.success) return "failed" // handleOps reverted (op validation failed)
      return (await this.l1.userOpSucceeded(s.txHash, row.userOpHash as Hex)) ? "mined" : "failed"
    }
    return null
  }

  private latestFees(row: InflightRow): Fees | null {
    const last = row.sendRecords.at(-1)
    return last ? { maxFeePerGas: BigInt(last.maxFeePerGas), maxPriorityFeePerGas: BigInt(last.maxPriorityFeePerGas) } : null
  }

  /** `max(currentFloor, prior × (1 + bumpPct))` on both fields, clamped at the gas caps — bump vs the prior pending tx or the node rejects it. */
  private async bumpFees(prior: Fees | null): Promise<Fees> {
    const floor = await this.l1.currentFloor()
    if (!prior) return floor
    const bump = (v: bigint): bigint => (v * BigInt(100 + this.config.bumpPct)) / 100n
    const clamp = (v: bigint, cap: bigint): bigint => (v > cap ? cap : v)
    return {
      maxFeePerGas: clamp(maxBig(floor.maxFeePerGas, bump(prior.maxFeePerGas)), this.config.feeCaps.maxFeePerGas),
      maxPriorityFeePerGas: clamp(maxBig(floor.maxPriorityFeePerGas, bump(prior.maxPriorityFeePerGas)), this.config.feeCaps.maxPriorityFeePerGas),
    }
  }

  private record(signed: SignedTx, reason: SendRecord["reason"]): SendRecord {
    return {
      txHash: signed.txHash,
      rawTx: signed.rawTx,
      maxFeePerGas: signed.fees.maxFeePerGas.toString(),
      maxPriorityFeePerGas: signed.fees.maxPriorityFeePerGas.toString(),
      reason,
      sentAt: this.now(),
    }
  }
}
