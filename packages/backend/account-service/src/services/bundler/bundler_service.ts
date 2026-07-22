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
  parseEventLogs,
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
import { opAllowlist } from "../opAllowlist.js"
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

export class BundlerService {
  private readonly nonceLock = new NonceLock()

  constructor(
    private readonly config: BundlerConfig,
    private readonly walletClient: WalletClient,
    private readonly publicClient: PublicClient,
    private readonly beneficiary: Address,
    private readonly withAccountLock: AccountLock,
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
    // Cross-process per-account lock first, then the in-process EOA serializer.
    return this.withAccountLock(account, () =>
      this.nonceLock.run(async () => {
        const code = await this.publicClient.getCode({ address: account })
        if (code && code !== "0x") return { account, deployed: false }

        const { txHash } = await deployAccount(
          this.walletClient,
          this.publicClient,
          this.config.factory,
          bootstrap,
        )
        if (!wait) return { account, deployed: false, pending: true, txHash }
        let receipt
        try {
          receipt = await this.publicClient.waitForTransactionReceipt({
            hash: txHash,
            timeout: LEGACY_RECEIPT_TIMEOUT_MS,
          })
        } catch (err) {
          if (err instanceof WaitForTransactionReceiptTimeoutError) {
            throw new HttpError(503, "deploy submitted but not yet mined — retry shortly", {
              retryAfterSec: RETRY_AFTER_PENDING_SEC,
            })
          }
          throw err
        }
        // A reverted deploy (the factory rejects only a zero bootstrap, so this is defensive) must
        // not be reported as a successful deploy.
        if (receipt.status !== "success") {
          throw new HttpError(502, "deploy transaction reverted")
        }
        return { account, deployed: true }
      }),
    )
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

    // A validation failure (e.g. a bad WebAuthn sig) makes handleOps revert. viem's
    // gas estimation surfaces that as a throw before the tx is even sent; a revert
    // that slips past estimation surfaces as a reverted receipt. Both are the same
    // outcome: the op never executed, the relay failed — never a clean success.
    // The send + wait run under the EOA serializer so the nonce advances cleanly.
    const { txHash, receipt } = await this.nonceLock.run(async () => {
      let hash: Hex
      try {
        hash = (await this.walletClient.writeContract({
          address: ENTRYPOINT,
          abi: EntryPointAbi,
          functionName: "handleOps",
          args: [[userOp], this.beneficiary],
        } as any)) as Hex
      } catch (err) {
        // An undeployed sender (AA20 — the client raced its own deploy) is retryable, never
        // terminal: the op is fine, it just needs the deploy to mine first.
        const code = await this.publicClient.getCode({ address: userOp.sender }).catch(() => undefined)
        if (!code || code === "0x") {
          console.warn("[bundler/bundle] sender not deployed yet", { userOpHash })
          throw new HttpError(503, "sender account not deployed yet — retry once the deploy confirms", {
            retryAfterSec: RETRY_AFTER_NOT_DEPLOYED_SEC,
            details: { reason: "not_deployed" },
          })
        }
        console.error("[bundler/bundle] handleOps relay failed (op validation reverted)", { userOpHash, err })
        throw new HttpError(502, "handleOps relay failed (op validation reverted)")
      }
      if (!wait) return { txHash: hash, receipt: undefined }
      try {
        return {
          txHash: hash,
          receipt: await this.publicClient.waitForTransactionReceipt({
            hash,
            timeout: LEGACY_RECEIPT_TIMEOUT_MS,
          }),
        }
      } catch (err) {
        if (err instanceof WaitForTransactionReceiptTimeoutError) {
          throw new HttpError(503, "handleOps submitted but not yet mined — retry shortly", {
            retryAfterSec: RETRY_AFTER_PENDING_SEC,
          })
        }
        throw err
      }
    })

    if (!receipt) return { userOpHash, txHash, pending: true }

    if (receipt.status !== "success") {
      console.error("[bundler/bundle] handleOps tx reverted", { txHash, userOpHash })
      throw new HttpError(502, "handleOps reverted (op validation failed)")
    }

    // Decode only EntryPoint logs, then match exactly one event — receipt logs are
    // global to the tx.
    const events = parseEventLogs({
      abi: EntryPointAbi,
      eventName: "UserOperationEvent",
      logs: receipt.logs.filter((l) => getAddress(l.address) === getAddress(ENTRYPOINT)),
    })
    const matched = events.filter(
      (e) =>
        (e.args.userOpHash as Hex).toLowerCase() === userOpHash.toLowerCase() &&
        getAddress(e.args.sender as Address) === getAddress(userOp.sender),
    )
    if (matched.length !== 1) {
      console.error("[bundler/bundle] no unique UserOperationEvent", { txHash, userOpHash, count: matched.length })
      throw new HttpError(502, "no matching UserOperationEvent in receipt")
    }

    const success = matched[0].args.success as boolean
    if (!success) {
      // Sponsored but the op reverted in execution — the paymaster was charged.
      console.error("[bundler/bundle] sponsored op reverted on-chain (deposit burned)", { txHash, userOpHash })
    }
    return { userOpHash, success, txHash }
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
