/**
 * Receiver-side orchestrator. Takes one decoded `AztecSendTransferContent`
 * XMTP message (codec 2.0: required `txHash`, no `offchainEvent`) plus
 * context, runs the verification pipeline, and either inserts a
 * `direction:in` token transaction into the store or returns a
 * discriminated status the wiring can act on.
 *
 * Single entry point: `processMessage(input)`. **Never throws.**
 *
 * Pipeline order is load-bearing (cheap pre-filters first, expensive
 * verifier in the middle, dedup last so an attacker cannot short-circuit
 * verification by claiming a known `txHash`):
 *
 *   1. `txHash` presence (defensive; codec already enforces it required)
 *   2. memo length cap (defense-in-depth; codec already caps at 500)
 *   3. `senderTag` presence
 *   4. (removed in 2.0 — formerly a recipient pre-filter against
 *      `offchainEvent.recipient`; the verifier is now the sole
 *      authority for recipient equality)
 *   5. forward-resolve `senderTag → senderL2Address` via the tag registry
 *   6. build verifier claims (`useRawAmount: true`)
 *   6a. `node.getTxReceipt(txHash)` — if `receipt.blockNumber` is undefined
 *       (tx not mined OR receiver's PXE hasn't scanned the block yet),
 *       return `deferred("block-not-yet-available")` with `pendingHint`
 *       populated; the driver writes the hint to `PendingReceiveHintStore`
 *       before advancing the cursor and the `PendingReceiveHintPoller`
 *       handles re-verification. If receipt has a `blockNumber`, override
 *       claims `blockNumber` with the receipt-derived value (the receipt
 *       is the authority) and continue. On `getTxReceipt` throw, return
 *       `deferred("node-unavailable")`.
 *   7. `verifier.verify(claims)` — under `MessageDelivery.ONCHAIN_UNCONSTRAINED`
 *      the verifier scopes a `getPrivateEvents(txHash=X)` query against the
 *      recipient's keys, asserts the on-chain event matches the claims,
 *      and returns the **decoded on-chain event** (not the claims echoed
 *      back). Three non-ok outcomes:
 *        - `rejected` → claims-vs-event mismatch (permanent)
 *        - `threw` → infrastructure / PXE-not-synced (transient defer)
 *   8. authoritative recipient check: `event.to === currentAccount.l2Address`
 *      (defense-in-depth against adapter misconfiguration). Reads the
 *      verifier-returned `event.to`, which is the decoded on-chain value.
 *   9. claims cross-check: `event.from === claims.sender`
 *   10. contact display attach: `contacts.findByL2Address(event.from)`
 *   11. dedup-by-`txHash`: insert OR short-circuit `duplicate`
 *
 * The receiver depends only on `@obsidion/sdk` *types* and the injected
 * adapters / structural collaborators. No React Native, no XMTP SDK, no
 * PXE imports — so the entire pipeline is unit-testable with hand-rolled
 * mocks.
 */

import { NoAccountError } from "../core/storages/TransactionStorage"

import type {
  ContactsByL2,
  DeferReason,
  ITagForwardResolver,
  ITokenTransferVerifier,
  PendingHintWritePayload,
  ReceiveInput,
  ReceiveStatus,
  RejectReason,
  TransactionStoreWrites,
  TransferEventClaimsEnvelope,
} from "./receiverTypes.js"
import type { NodeLike } from "../core/services/transactions/nodeLike.js"
import type { TokenInTxService } from "../types/tokens.js"

/** Mirror of the codec-side cap so the receiver's gate matches the wire format. */
const MEMO_MAX_LENGTH = 500

export type ReceiverLogger = {
  warn(message: string, context?: Record<string, unknown>): void
}

const noopLogger: ReceiverLogger = { warn: () => undefined }

// TODO: make sure this is non-blocking and benchmark in the tests.
export class TransferReceiver {
  constructor(
    private readonly verifier: ITokenTransferVerifier,
    private readonly tags: ITagForwardResolver,
    private readonly contacts: ContactsByL2,
    private readonly store: TransactionStoreWrites,
    private readonly node: NodeLike,
    private readonly logger: ReceiverLogger = noopLogger,
  ) {}

  async processMessage(input: ReceiveInput): Promise<ReceiveStatus> {
    try {
      return await this.run(input)
    } catch (cause) {
      // The pipeline is designed so every checked path returns a
      // discriminated status. This catch is a safety net for the genuinely
      // unexpected — e.g. a downstream-store throw that isn't NoAccountError.
      // We surface it as a defer so the wiring can retry once before
      // flushing.
      if (cause instanceof NoAccountError) {
        return deferred("no-account")
      }
      this.logger.warn("[TransferReceiver] unexpected throw", { cause: describeCause(cause) })
      return { status: "deferred", reason: "store-write-failure", retryAfter: undefined }
    }
  }

  private async run(input: ReceiveInput): Promise<ReceiveStatus> {
    const { content, currentAccount } = input

    // 1. txHash presence — codec 2.0 already enforces this required;
    //    re-check defensively so a malformed payload that somehow slipped
    //    past the codec doesn't blow up the receipt probe below.
    if (!content.txHash) {
      return rejected("no-tx-hash")
    }

    // 2. Memo length cap. Defense-in-depth: the codec schema already caps
    //    memo at 500; we re-apply the same bound so the store contract is
    //    independent of any future codec drift.
    if (typeof content.memo === "string" && content.memo.length > MEMO_MAX_LENGTH) {
      return rejected("schema-invalid")
    }

    // 3. senderTag presence — without it we cannot resolve `claims.sender`.
    const senderTag = content.senderTag?.trim()
    if (!senderTag) {
      return rejected("no-sender-tag")
    }

    // 4. (removed in 2.0) — formerly a cheap pre-filter against
    //    `content.offchainEvent.recipient`. With no envelope on the wire,
    //    the verifier (step 7) is the sole authority for recipient
    //    equality and a defense-in-depth check runs on the decoded
    //    `event.to` in step 8.

    // 5. Forward-resolve senderTag → L2 address via the tag registry. The
    //    verifier in step 7 cryptographically confirms this resolution
    //    matches the on-chain `event.from`. If the resolver throws (network
    //    outage / ens-gateway 5xx) we defer; the next poll retries.
    let resolved: { l2Address: string } | null
    try {
      resolved = await this.tags.resolveL2(senderTag, currentAccount.rollupId)
    } catch (cause) {
      this.logger.warn("[TransferReceiver] tag resolver threw", {
        senderTag,
        cause: describeCause(cause),
      })
      return deferred("tag-resolver-unavailable")
    }
    if (!resolved) {
      return rejected("sender-tag-unknown")
    }
    const senderL2Address = resolved.l2Address

    // 6. Build the verifier claims directly from the wire payload. Under
    //    2.0 there is no offchain envelope — the verifier scopes its
    //    on-chain event lookup by `txHash` and asserts the decoded event
    //    matches these claims.
    const claims: TransferEventClaimsEnvelope = {
      sender: senderL2Address,
      recipient: currentAccount.l2Address,
      amount: content.amount,
      blockNumber: 0, // overridden post-receipt-probe in step 6a
      txHash: content.txHash,
      useRawAmount: true,
    }

    // 6a. Receipt probe. Source of truth for the block the tx was mined in.
    //     - On node throw → transient defer; no verifier call, no hint write.
    //     - No `blockNumber` on receipt → the tx is either still in mempool
    //       (pre-mine / proposed) OR PXE hasn't scanned the including block
    //       yet. Either way the verifier can't possibly succeed yet, so we
    //       hand a hint payload (claims-only, no envelope) to the driver and
    //       let the `PendingReceiveHintPoller` re-attempt verification once
    //       the receipt resolves with a block.
    //     - `blockNumber` present → use it as the receipt-derived
    //       `claims.blockNumber` before invoking the verifier.
    let receiptBlockNumber: number | undefined
    try {
      const receipt = await this.node.getTxReceipt(content.txHash)
      receiptBlockNumber = receipt.blockNumber
    } catch (cause) {
      this.logger.warn("[TransferReceiver] node.getTxReceipt threw", {
        txHash: content.txHash,
        cause: describeCause(cause),
      })
      return deferred("node-unavailable")
    }

    if (receiptBlockNumber === undefined) {
      const pendingHint: PendingHintWritePayload = {
        txHash: content.txHash,
        claims,
        senderTag,
        xmtpMessageId: input.xmtpMessageId,
        memo: content.memo,
        tokenAddress: content.token,
        tokenSymbol: content.tokenSymbol,
        tokenDecimals: content.decimals,
      }
      return deferred("block-not-yet-available", { pendingHint })
    }

    const finalClaims: TransferEventClaimsEnvelope = {
      ...claims,
      blockNumber: receiptBlockNumber,
    }

    // 7. Verifier — the cryptographic gate. Stateless from the receiver's
    //    perspective: a `false` return is mapped to a transient deferred,
    //    and the wiring decides when to flush to a final rejection.
    const verifyResult = await this.verifier.verify(finalClaims)
    if (!verifyResult.ok) {
      if (verifyResult.reason === "rejected") {
        return deferred("verifier-rejected-transient")
      }
      this.logger.warn("[TransferReceiver] verifier threw", {
        cause: describeCause(verifyResult.cause),
      })
      return { status: "deferred", reason: "verifier-threw", retryAfter: undefined }
    }
    const event = verifyResult.event

    // 8. Authoritative recipient check. Reads from the *verified* event,
    //    not from the attacker-controlled payload. In a correctly
    //    configured adapter this is a tautology because the verifier
    //    already proved `claims.recipient === event.to` and the receiver
    //    set `claims.recipient = currentAccount.l2Address`. The guard
    //    fires only when the adapter was constructed against the wrong
    //    account context.
    if (!equalsCanonical(event.to, currentAccount.l2Address)) {
      return rejected("recipient-not-self")
    }

    // 9. Sender cross-check — same defense-in-depth reasoning as step 8.
    if (!equalsCanonical(event.from, finalClaims.sender)) {
      return rejected("claims-mismatch")
    }

    // 10. Contact display attribution. Pure display metadata — the
    //     authoritative sender is `event.from`. `payload.senderTag` is NOT
    //     used here for *verification* (it was already consumed in step 5
    //     as a tag-registry lookup key, then validated by the verifier);
    //     it is, however, the right human-readable string to attribute the
    //     row to when no local contact exists.
    let displayFrom = event.from
    try {
      const contact = await this.contacts.findByL2Address(event.from)
      if (contact?.tag) {
        displayFrom = contact.tag
      } else if (this.contacts.registerL2) {
        // ⚠️⚠️⚠️ TESTING-ONLY AUTO-CONTACT REGISTRATION ⚠️⚠️⚠️
        //
        // First-time verified receive from a sender whose tag we don't
        // have locally → silently write `{ tag: senderTag, address:
        // event.from, addressKind: "aztec-l2", verified: true }` into
        // `ContactStorage` so the activity row and bell notification show
        // a human-readable tag instead of a truncated L2 address.
        //
        // Why this is safe-ish today: by the time we get here the
        // verifier has cryptographically confirmed `claims.sender ===
        // event.from` (steps 7-9), and step 5 forward-resolved
        // `senderTag → senderL2Address` against ens-gateway and matched
        // it against `claims.sender`. So the `(senderTag, event.from)`
        // pair was *transitively* certified by the verifier — it's not
        // attacker-controlled in the way the raw XMTP payload is.
        //
        // Why this is still test-only and not a product feature:
        //   - No user consent / opt-in. We auto-add anyone who pays us.
        //   - No conflict handling (existing entry with same tag but
        //     different address, existing entry under a different name,
        //     etc.) — the adapter swallows duplicate-throws blindly.
        //   - No "pending bucket" UX so the user can decline an unknown
        //     sender; we just commit them to the address book.
        //   - The implementation also stuffs `name: senderTag` which
        //     collides with `ContactStorage`'s name-uniqueness rule the
        //     first time a tag and an existing name match by lowercase.
        //
        // TODO(testing-only — replace with real sender-recognition flow):
        //   When the proper unknown-sender UX lands (likely an in-app
        //   "unknown sender" bucket with accept/reject + optional rename),
        //   drop the `registerL2?` call here, drop the field from
        //   `ContactsByL2`, and drop the wiring in the mobile adapter.
        //   This block exists purely so `xmtp-bot send-payment` end-to-end
        //   tests produce tag-attributed rows during development.
        try {
          await this.contacts.registerL2({
            tag: content.senderTag,
            l2Address: event.from,
          })
          displayFrom = content.senderTag
        } catch (cause) {
          // Auto-registration is best-effort; a race / duplicate / name
          // clash leaves `displayFrom` at the raw L2 address.
          this.logger.warn("[TransferReceiver] auto-register contact failed", {
            cause: describeCause(cause),
          })
        }
      }
    } catch (cause) {
      // A contact lookup failure is not fatal — fall back to raw L2
      // address attribution. We DO log, because a healthy ContactStorage
      // should not throw on read.
      this.logger.warn("[TransferReceiver] contact lookup threw", {
        cause: describeCause(cause),
      })
    }

    // 11. Pre-lock dedup. Skip the verifier-followup work if the row already
    //     exists. The store's in-lock check is the actual correctness
    //     guarantee under cross-writer races (driver + open-DM hook); this
    //     pre-check is an optimization that surfaces `duplicate` status
    //     without acquiring the receive-write lock.
    const existing = await this.store.findByTxHash(event.txHash)
    if (existing) {
      return { status: "duplicate", txHash: event.txHash }
    }

    const token: TokenInTxService = buildTokenInTxService({
      address: content.token,
      symbol: content.tokenSymbol,
      decimals: content.decimals,
      rawAmount: event.amount,
    })

    // 12. Insert with in-lock idempotency. If the pre-check missed because of
    //     a race, `inserted: false` tells us another writer beat us to it,
    //     and we report `duplicate` instead of `accepted` so callers (driver,
    //     useXmtpConversation) keep correct accounting.
    const { tx, inserted } = await this.store.addIncomingTokenTransaction({
      txHash: event.txHash,
      from: displayFrom,
      senderL2Address: event.from,
      to: currentAccount.tag,
      token,
      timestamp: input.receivedAtMs,
      memo: content.memo,
      xmtpMessageId: input.xmtpMessageId,
    })

    if (!inserted) {
      return { status: "duplicate", txHash: event.txHash }
    }
    return { status: "accepted", txHash: event.txHash, transaction: tx }
  }
}

/**
 * Case-insensitive equality for canonical hex addresses. Both sides are
 * already `0x`-prefixed; lowercasing is enough.
 */
function equalsCanonical(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false
  return a.toLowerCase() === b.toLowerCase()
}

function rejected(reason: RejectReason, cause?: unknown): ReceiveStatus {
  return { status: "rejected", reason, cause }
}

function deferred(
  reason: DeferReason,
  extras: { pendingHint?: PendingHintWritePayload } = {},
): ReceiveStatus {
  return {
    status: "deferred",
    reason,
    retryAfter: undefined,
    pendingHint: extras.pendingHint,
  }
}

function describeCause(cause: unknown): string {
  if (cause instanceof Error) return `${cause.name}: ${cause.message}`
  return String(cause)
}

/**
 * Build the `TokenInTxService` row for the store. The raw amount is the
 * verifier-attested bigint string; we convert to a human-readable number
 * to match the existing send-path convention.
 *
 * Note: this conversion uses `Number()` which loses precision for amounts
 * past 2^53. That's the existing send-path's precision model — when the
 * wallet needs full-precision accounting (e.g. audit trails) the
 * verifier's `claims.amount` string is the source of truth.
 */
function buildTokenInTxService(args: {
  address: string
  symbol: string | undefined
  decimals: number
  rawAmount: string
}): TokenInTxService {
  const symbol = args.symbol?.trim() || "?"
  const display = rawToDisplay(args.rawAmount, args.decimals)
  return {
    address: args.address,
    name: symbol,
    symbol,
    decimals: args.decimals,
    logo: "",
    amount: display,
    price: 0,
  }
}

function rawToDisplay(rawAmount: string, decimals: number): number {
  // Defensive: a malformed string at this point would already have failed
  // the verifier; still, fall back to 0 rather than throwing.
  let raw: bigint
  try {
    raw = BigInt(rawAmount)
  } catch {
    return 0
  }
  if (decimals <= 0) return Number(raw)
  const divisor = 10n ** BigInt(decimals)
  const whole = raw / divisor
  const remainder = raw % divisor
  // Combine whole + fractional through `Number`. For typical token decimals
  // (≤ 18) this fits comfortably below 2^53 for reasonable balances.
  return Number(whole) + Number(remainder) / Number(divisor)
}
