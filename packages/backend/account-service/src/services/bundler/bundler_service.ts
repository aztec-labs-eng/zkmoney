/**
 * BundlerService — the account deploy and the allowlisted inline relay (plan
 * §3.3, §4.3 re-check).
 *
 * bundle() relays handleOps inline (writeContract + waitForTransactionReceipt)
 * rather than through the pin's void-returning helper, so it recovers the L1
 * txHash AND the UserOperationEvent.success flag. The distinction matters: a
 * validation failure (e.g. a bad WebAuthn sig) reverts the whole handleOps tx,
 * while an execution failure (e.g. a userSignup losing the name race) does NOT —
 * EntryPoint catches it, emits success=false, and the paymaster is still charged.
 * Neither is a clean 200.
 */

import {
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
  TransactionNotFoundError,
  WaitForTransactionReceiptTimeoutError,
  getAddress,
  hexToBigInt,
  parseEventLogs,
  size,
  slice,
} from "viem"
import {
  EntryPointAbi,
  type PackedUserOperation,
  deployAccount,
  getUserOpHash,
  predictAccountAddress,
  readUserAddress,
} from "@oxide/l1-contracts"

import { ENTRYPOINT } from "../../clients.js"
import type { AccountLock } from "../../db/advisoryLock.js"
import { HttpError } from "../../httpError.js"
import type { InflightRow, PgInflightStore } from "../../stores/PgInflightStore.js"
import { opAllowlist } from "../opAllowlist.js"
import { serializeUserOp } from "../userOp.js"
import { bundlerAllowlistConfig, type BundlerConfig } from "./config.js"

export interface DeployResult {
  account: Address
  deployed: boolean
  /** Async mode: the deploy tx is submitted and not yet mined. */
  pending?: boolean
  txHash?: Hex
}

export interface BundleResult {
  userOpHash: Hex
  success: boolean
  txHash: Hex
}

/** Async-mode bundle acceptance: submitted, receipt not awaited. */
export interface BundleAccepted {
  userOpHash: Hex
  txHash: Hex
  pending: true
}

// Legacy sync waits are bounded UNDER the gateway ceiling (30s staging CloudFront) so a slow
// mine surfaces as a clean typed 503 instead of an empty-body gateway 504.
const LEGACY_RECEIPT_TIMEOUT_MS = 20_000
const RETRY_AFTER_PENDING_SEC = 30
const RETRY_AFTER_NOT_DEPLOYED_SEC = 15

/**
 * Serializes the bundler EOA's transactions so each fetches a fresh pending nonce
 * and submits one at a time. This is the "single bundler-EOA nonce manager" of Q8
 * (one EOA, strictly serialized, batch-capable) — not viem's process-global
 * `nonceManager`, which leaks a phantom increment when a write re-prepares for gas
 * estimation and desyncs the count across concurrent requests. A task that rejects
 * doesn't break the chain: the next task still runs.
 */
export class NonceLock {
  private tail: Promise<unknown> = Promise.resolve()

  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task, task)
    this.tail = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }
}

/** How long a legacy (blocking) caller waits on its journaled row before getting a retryable 503. */
const LEGACY_ROW_TIMEOUT_MS = 20_000
const LEGACY_ROW_POLL_MS = 500

/**
 * Margin subtracted from an op's own validity when setting `drive_until`, so the driver stops
 * driving — and can still land a same-nonce cancel — before the grant it depends on lapses.
 */
const DRIVE_MARGIN_SECONDS = 120
/** A deploy carries no op deadline of its own, so its drive window is a flat maximum pending age. */
const DEPLOY_MAX_PENDING_SECONDS = 900

/**
 * `paymasterAndData` is paymaster(20) ++ verificationGasLimit(16) ++ postOpGasLimit(16) ++
 * validUntil(6) ++ validAfter(6) ++ signature, so the grant's expiry sits at byte 52.
 */
function paymasterValidUntil(paymasterAndData: Hex): bigint | null {
  if (size(paymasterAndData) < 58) return null
  return hexToBigInt(slice(paymasterAndData, 52, 58))
}

export class BundlerService {
  private readonly nonceLock = new NonceLock()

  constructor(
    private readonly config: BundlerConfig,
    private readonly walletClient: WalletClient,
    private readonly publicClient: PublicClient,
    private readonly beneficiary: Address,
    private readonly withAccountLock: AccountLock,
    /** The in-flight journal. Accepting work means journaling it; the leased driver submits it. */
    private readonly inflight: PgInflightStore,
    private readonly now: () => number = () => Math.floor(Date.now() / 1000),
    /** How long a blocking caller waits on its row before a retryable 503. Shortened in tests. */
    private readonly legacyWaitMs: number = LEGACY_ROW_TIMEOUT_MS,
  ) {}

  get bundlerEOA(): Address {
    return this.beneficiary
  }

  /** The userOp.gasFees floor advertised on /bundler/info; the sponsor enforces it. */
  get userOpFeeFloor(): { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint } {
    return {
      maxFeePerGas: this.config.feeFloors.userOpMaxFeeFloorWei,
      maxPriorityFeePerGas: this.config.feeFloors.userOpTipFloorWei,
    }
  }

  /** The EntryPoint's hash of `userOp` — the value the gate binds and the event keys on. */
  userOpHash(userOp: PackedUserOperation): Promise<Hex> {
    return getUserOpHash(this.publicClient, ENTRYPOINT, userOp)
  }

  /**
   * predict -> deploy-if-needed. Idempotent: a double-tapped deploy returns
   * `deployed: false` on the second call, no revert. The account signs its own UserOps
   * with the bootstrap key until it installs its first r1 key (a regular UserOp), so
   * there is no separate upgrade step here.
   *
   * Legacy mode waits (bounded) for the receipt; async mode returns as soon as the tx is
   * submitted, with dedupe during the unmined window limited to the `getCode` fast-path —
   * one reason async is gated off in production until the journal-backed driver exists.
   *
   * The predicted account (a fixed CREATE2 of the bootstrap key) keys a Postgres
   * advisory lock that serializes the deploy ACROSS service processes — without it two
   * replicas could both see no code and race the deploy into a CREATE2 collision. Inside
   * that lock the in-process EOA serializer submits the tx. The second caller blocks,
   * then sees deployed code and skips the deploy.
   *
   * The bundle() relay still only serializes the EOA per process, so two replays across
   * replicas can race the same EOA nonce — that surfaces as a retryable "nonce too low"
   * reject, a liveness wrinkle, not the unrecoverable CREATE2 hazard deploy has. A single
   * relay worker is the cross-process answer when needed.
   */
  async deploy(bootstrap: Address, opts: { wait?: boolean } = {}): Promise<DeployResult> {
    const wait = opts.wait ?? true
    const account = await predictAccountAddress(this.publicClient, this.config.factory, bootstrap)
    // The per-account lock still serializes acceptance across replicas, so two callers can't both
    // decide the account needs a deploy row.
    return this.withAccountLock(account, async () => {
      const code = await this.publicClient.getCode({ address: account })
      if (code && code !== "0x") return { account, deployed: false }

      // Accepting work means journaling it. A conflict is an open deploy for this account that
      // another caller (or an earlier re-POST) already journaled — dedupe onto it rather than
      // opening a second submission chain.
      const insert = await this.inflight.insertDeploy({
        account,
        bootstrap,
        driveUntil: this.now() + DEPLOY_MAX_PENDING_SECONDS,
      })
      const rowId =
        insert.kind === "inserted" ? insert.id : (await this.inflight.getOpenDeploy(account))?.id

      if (!wait) return { account, deployed: false, pending: true }
      if (rowId === undefined) return { account, deployed: false, pending: true }

      const row = await this.waitForRow(rowId)
      if (!row) {
        throw new HttpError(503, "deploy submitted but not yet mined — retry shortly", {
          retryAfterSec: RETRY_AFTER_PENDING_SEC,
        })
      }
      if (row.status !== "mined") throw new HttpError(502, "deploy did not complete")
      return { account, deployed: true }
    })
  }

  /**
   * Block a legacy caller until its journaled row reaches a terminal state. Returns null on
   * timeout — the row keeps driving, so a retry of the same request converges on it.
   */
  private async waitForRow(id: number, timeoutMs = this.legacyWaitMs): Promise<InflightRow | null> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const row = await this.inflight.get(id)
      if (row && (row.status === "mined" || row.status === "failed" || row.status === "expired")) return row
      if (Date.now() >= deadline) return null
      await new Promise((r) => setTimeout(r, LEGACY_ROW_POLL_MS))
    }
  }

  /**
   * Re-validate the op (defense in depth — the full op is present, so the
   * paymaster gas slice is re-checked too) and relay it inline. Reports tx-revert,
   * a missing event, and execution success:false as distinct outcomes. Async mode
   * returns at submission; legacy mode waits (bounded) for the receipt.
   */
  async bundle(
    userOp: PackedUserOperation,
    userOpHash: Hex,
    opts: { wait?: boolean } = {},
  ): Promise<BundleResult | BundleAccepted> {
    const wait = opts.wait ?? true
    const allow = opAllowlist(userOp, bundlerAllowlistConfig(this.config))
    if (!allow.ok) {
      throw new HttpError(400, `op not allowlisted: ${allow.reason}`)
    }

    // Idempotency anchor: the same signed op maps to its existing row rather than opening a second
    // submission chain. Terminal rows answer from the journal; open ones report progress.
    const existing = await this.inflight.getByUserOpHash(userOpHash)
    if (existing) return this.fromRow(existing, userOpHash, wait)

    // The driver must stop driving before the grant this op depends on lapses, leaving room for a
    // same-nonce cancel to land. The NameClaim deadline binds it further on a signup.
    const validUntil = paymasterValidUntil(userOp.paymasterAndData)
    const deadlines = [validUntil, allow.domainDeadline].filter((d): d is bigint => d !== null)
    const driveUntil = deadlines.length
      ? Number(deadlines.reduce((a, b) => (a < b ? a : b))) - DRIVE_MARGIN_SECONDS
      : this.now() + DEPLOY_MAX_PENDING_SECONDS

    const params = {
      account: userOp.sender,
      userOpHash,
      opNonce: userOp.nonce,
      // bigint fields can't go into jsonb; store the wire shape the driver converts back.
      packedOp: serializeUserOp(userOp) as unknown as Record<string, unknown>,
      driveUntil,
    }
    const insert = allow.nameHash
      ? await this.inflight.insertSignupBundle({ ...params, nameHash: allow.nameHash })
      : await this.inflight.insertUpdateBundle(params)

    if (insert.kind === "conflict") {
      // Only THIS op's row may answer for it. A re-POST of the same signed op maps onto its own
      // row by hash — that is the idempotency anchor.
      const anchored = await this.inflight.getByUserOpHash(userOpHash)
      if (anchored) return this.fromRow(anchored, userOpHash, wait)
      // Otherwise a different op already drives this EntryPoint nonce (the fanout guard). Its
      // progress says nothing about this one, and reporting it would hand the caller a success
      // for an op that was never submitted — so refuse and let them re-read state and re-sign.
      throw new HttpError(409, "a different op already occupies this account nonce; re-sign")
    }

    if (!wait) return { userOpHash, txHash: undefined as unknown as Hex, pending: true }

    const row = await this.waitForRow(insert.id)
    if (!row) {
      throw new HttpError(503, "handleOps submitted but not yet mined — retry shortly", {
        retryAfterSec: RETRY_AFTER_PENDING_SEC,
      })
    }
    return this.terminalResult(row, userOpHash)
  }

  /** Answer a re-POST from an existing row: terminal rows resolve, open ones report pending. */
  private async fromRow(
    row: InflightRow,
    userOpHash: Hex,
    wait: boolean,
  ): Promise<BundleResult | BundleAccepted> {
    if (row.status === "mined" || row.status === "failed" || row.status === "expired") {
      return this.terminalResult(row, userOpHash)
    }
    if (!wait) return { userOpHash, txHash: this.lastHash(row), pending: true }
    const settled = await this.waitForRow(row.id)
    if (!settled) {
      throw new HttpError(503, "handleOps submitted but not yet mined — retry shortly", {
        retryAfterSec: RETRY_AFTER_PENDING_SEC,
      })
    }
    return this.terminalResult(settled, userOpHash)
  }

  /** Map a terminal row onto the legacy wire contract (200 success / 502 with the same shape). */
  private terminalResult(row: InflightRow, userOpHash: Hex): BundleResult {
    const txHash = this.lastHash(row)
    // An expired row never executed; the client must re-sign rather than read it as a failure.
    // The reason is what makes that actionable: expiry is decided here in block time, and a client
    // comparing its own clock against the grant cannot tell this apart from a transient refusal.
    if (row.status === "expired") {
      throw new HttpError(409, "the sponsorship window lapsed before the op mined; re-sign", {
        details: { reason: "grant_expired" },
      })
    }
    if (row.status !== "mined") {
      // Sponsored but the op did not succeed on-chain — the paymaster was charged. The router
      // renders success:false as the legacy 502 shape.
      console.error("[bundler/bundle] sponsored op did not succeed on-chain", { txHash, userOpHash })
    }
    return { userOpHash, success: row.status === "mined", txHash }
  }

  private lastHash(row: InflightRow): Hex {
    return (row.sendRecords.at(-1)?.txHash ?? "0x") as Hex
  }

  /**
   * Chain-derived registration status: the account has code, and the Registry resolves the name to it.
   * When `deployTx` is supplied, also reports whether THIS service's RPC still knows that tx —
   * the resume driver uses it to decide a re-POST, and only the submitter's RPC can answer soundly
   * (the client's own RPC may never have seen a still-pending tx). A definitive "not found" means
   * dropped; any ambiguous RPC error stays "known" so the client won't re-POST over a live tx.
   */
  async status(
    account: Address,
    nameHash: Hex,
    deployTx?: Hex,
  ): Promise<{ deployed: boolean; registered: boolean; deployTxKnown?: boolean }> {
    const [code, claimant] = await Promise.all([
      this.publicClient.getCode({ address: account }),
      readUserAddress(this.publicClient, this.config.registry, nameHash),
    ])
    const result: { deployed: boolean; registered: boolean; deployTxKnown?: boolean } = {
      deployed: !!code && code !== "0x",
      registered: claimant.toLowerCase() === account.toLowerCase(),
    }
    if (deployTx) {
      result.deployTxKnown = await this.publicClient
        .getTransaction({ hash: deployTx })
        .then(
          () => true,
          (err) => !(err instanceof TransactionNotFoundError),
        )
    }
    return result
  }
}
