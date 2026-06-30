/**
 * BundlerService — the two-tx bootstrap and the allowlisted inline relay (plan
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
  getAddress,
  parseEventLogs,
} from "viem"
import {
  EntryPointAbi,
  type PackedUserOperation,
  type R1KeyArg,
  deployAccount,
  getUserOpHash,
  isUpgraded,
  predictAccountAddress,
  upgradeToR1,
} from "@oxide/l1-contracts"

import { ENTRYPOINT } from "../../clients.js"
import type { AccountLock } from "../../db/advisoryLock.js"
import { HttpError } from "../../httpError.js"
import { opAllowlist } from "../opAllowlist.js"
import { bundlerAllowlistConfig, type BundlerConfig } from "./config.js"

export interface BootstrapInput {
  bootstrap: Address
  r1Key: R1KeyArg
  metadata: Hex
  upgradeSignature: Hex
}

export interface BootstrapResult {
  account: Address
  deployed: boolean
}

export interface BundleResult {
  userOpHash: Hex
  success: boolean
  txHash: Hex
}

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

  /** The EntryPoint's hash of `userOp` — the value the gate binds and the event keys on. */
  userOpHash(userOp: PackedUserOperation): Promise<Hex> {
    return getUserOpHash(this.publicClient, ENTRYPOINT, userOp)
  }

  /**
   * predict -> deploy-if-needed (waits) -> upgradeToR1 (waits). 409 only when the
   * account is already deployed AND upgraded (re-running upgrade would revert).
   *
   * The predicted account (a fixed CREATE2 of the bootstrap key) keys a Postgres
   * advisory lock that serializes the whole predict->deploy->upgrade ACROSS service
   * processes — without it two replicas could both see no code and race the deploy
   * into a CREATE2 collision. Inside that lock the in-process EOA serializer orders
   * the two txs so they land as a unit. A double-tapped bootstrap is then safe: the
   * second caller blocks, then sees deployed code and either skips the deploy or 409s.
   *
   * The bundle() relay still only serializes the EOA per process, so two replays
   * across replicas can race the same EOA nonce — that surfaces as a retryable
   * "nonce too low" reject, a liveness wrinkle, not the unrecoverable CREATE2 hazard
   * bootstrap has. A single relay worker is the cross-process answer when needed.
   */
  async bootstrap(input: BootstrapInput): Promise<BootstrapResult> {
    const account = await predictAccountAddress(this.publicClient, this.config.factory, input.bootstrap)
    // Cross-process per-account lock first, then the in-process EOA serializer.
    return this.withAccountLock(account, () =>
      this.nonceLock.run(async () => {
        const code = await this.publicClient.getCode({ address: account })

        let deployed = false
        if (!code || code === "0x") {
          await deployAccount(this.walletClient, this.publicClient, this.config.factory, input.bootstrap, {
            waitForReceipt: true,
          })
          deployed = true
        } else if (await isUpgraded(this.publicClient, account)) {
          throw new HttpError(409, "account already deployed and upgraded")
        }

        await upgradeToR1(
          this.walletClient,
          this.publicClient,
          account,
          input.r1Key,
          input.metadata,
          input.upgradeSignature,
          { waitForReceipt: true },
        )
        // deployAccount/upgradeToR1 wait for their receipts but their returned status is
        // discarded, so a reverted upgrade would silently leave the account in bootstrap
        // mode. Verify.
        if (!(await isUpgraded(this.publicClient, account))) {
          throw new HttpError(502, "bootstrap upgrade did not take effect")
        }
        return { account, deployed }
      }),
    )
  }

  /**
   * Re-validate the op (defense in depth — the full op is present, so the
   * paymaster gas slice is re-checked too) and relay it inline. Reports tx-revert,
   * a missing event, and execution success:false as distinct outcomes.
   */
  async bundle(userOp: PackedUserOperation, userOpHash: Hex): Promise<BundleResult> {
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
        console.error("[bundler/bundle] handleOps relay failed (op validation reverted)", { userOpHash, err })
        throw new HttpError(502, "handleOps relay failed (op validation reverted)")
      }
      return { txHash: hash, receipt: await this.publicClient.waitForTransactionReceipt({ hash }) }
    })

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
}
