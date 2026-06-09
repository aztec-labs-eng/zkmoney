/**
 * ConnectBackReceiver — sharer-side orchestrator for the QR / link contact
 * handshake (plan: docs/plans/2026-06-05-001-feat-qr-contact-handshake-plan.md,
 * Unit 9).
 *
 * A scanner (B) who resolved the sharer's (A's) encrypted connect sends an XMTP
 * **connect-back** carrying the redeemed `uuid`. This receiver runs on the
 * *sharer's* device. Given the redeemed `uuid` plus the authenticated sender's
 * XMTP address, it:
 *
 *   1. Looks the `uuid` up in `IssuedConnectStorage` — the local ledger of connects
 *      THIS device minted. No entry → the connect-back doesn't correspond to a
 *      connect we issued (unknown UUID, or a reinstall lost the store). Graceful
 *      `accepted`, no add. (v5 routes unknown UUIDs to a message request.)
 *   2. Reverse-resolves the sender's XMTP address to a tag/L2 binding via the
 *      injected port (ens-gateway, off the handshake critical path — the connect
 *      is self-contained). A `null` here means the scanner simply has no gateway
 *      tag yet (404, COMMON) — NOT a failure; we still add them handle-only.
 *   3. Adds the scanner as a contact (provenance `"qr-scan"`), idempotent.
 *   4. Deletes the connect on the server (single-use) and removes the local entry.
 *
 * **Never throws.** Like `TransferReceiver`, every checked path returns a
 * discriminated status. Cursor semantics on the driver side:
 *   - `accepted` / `rejected` / `duplicate` → terminal, cursor advances.
 *   - `deferred` → transient failure (reverse-resolve 5xx, connect-delete network
 *     error); cursor holds, the connect-back is re-presented next poll. The
 *     connect is NOT deleted and the local entry is NOT removed on a defer, so a
 *     retry re-attempts cleanly.
 *
 * A connect-delete 403 (`ConnectDeleteForbiddenError` — corrupt/wrong deletion key)
 * is PERMANENT, not transient: the contact was already added, so we return a
 * terminal `accepted(true)`, drop the local ledger entry (the corrupt mapping
 * is useless), and rely on the server TTL to reclaim the un-revokable connect. A
 * permanent add conflict likewise returns a terminal `accepted(false)`. Neither
 * may re-loop.
 *
 * Depends only on injected structural collaborators — no React Native, no XMTP
 * SDK, no mobile gateway client. front-core cannot import the mobile
 * `EnsGatewayXmtpClient`; the mount injects an adapter that satisfies
 * `XmtpReverseResolver`.
 */

import { ConnectDeleteForbiddenError } from "@obsidion/sdk"

import type { Contact } from "../core/storages/ContactStorage.js"
import type { IssuedConnectRecord } from "../core/storages/IssuedConnectStorage.js"

/**
 * Reverse identity resolution port. The sharer maps the authenticated sender's
 * XMTP address back to a tag / L2 binding for display. Implementations wrap the
 * mobile `EnsGatewayXmtpClient.resolveByXmtpAddress` (bound to `ROLLUP_ID`).
 *
 * Contract:
 *   - resolves to `{ tag, l2 }` when the address owns a gateway tag,
 *   - resolves to `null` when the address has no tag (404 — common; the scanner
 *     just hasn't registered a tag), and
 *   - **throws** on a transient failure (5xx / network). A throw is the only
 *     signal that the receiver should `defer` rather than proceed.
 */
export interface XmtpReverseResolver {
  resolveByXmtp(xmtpAddress: string): Promise<{ tag: string; l2: string } | null>
}

/**
 * Local issued-connect ledger surface the receiver consumes. Structural subset of
 * `IssuedConnectStorage` so a hand-rolled fake satisfies it in tests, and the real
 * singleton satisfies it too.
 */
export interface IssuedConnectLookup {
  lookup(uuid: string): Promise<IssuedConnectRecord | null>
  remove(uuid: string): Promise<void>
}

/**
 * Server-side connect revoke surface. Structural subset of the sdk
 * `HandshakeConnectService`. `delete` is idempotent server-side (already-gone →
 * success); it throws only on a bad proof (403) or a transient/network error.
 */
export interface HandshakeConnectDeleter {
  delete(handle: string, deletionKey: string): Promise<void>
}

/**
 * Contact add surface. Wraps `ContactStorage.addOrMergeContact` — the
 * no-op-on-duplicate path (keyed on L2 address). We never call the throwing
 * `addEntry` from here. Optional consent hook lets the mount mark the
 * conversation `allowed` once the mutual add lands.
 */
export interface ConnectBackContacts {
  addOrMergeContact(entry: Contact): Promise<Contact>
  /** Optional: mark the sender's conversation consented after a successful add. */
  allowConsent?(xmtpAddress: string): Promise<void>
}

export interface ConnectBackReceiverLogger {
  warn(message: string, context?: Record<string, unknown>): void
}

const noopLogger: ConnectBackReceiverLogger = { warn: () => undefined }

/** Input to `process`: the redeemed UUID + the authenticated sender. */
export interface ConnectBackInput {
  /** The redeemed handshake UUID echoed back by the scanner. */
  uuid: string
  /**
   * The authenticated sender's XMTP (Ethereum-format) address, from
   * `getDmPeerAddress`. May be `null` (DM peer not resolvable) — treated as a
   * terminal no-add (we cannot attribute the connect-back to a sender).
   */
  senderXmtpAddress: string | null
  /**
   * This device's own XMTP address, used to ignore self-sent connect-backs.
   * Optional — omit when the wiring can't supply it.
   */
  ownXmtpAddress?: string | null
}

export type ConnectBackStatus =
  | { status: "accepted"; added: boolean }
  | { status: "deferred"; reason: ConnectBackDeferReason }

export type ConnectBackDeferReason =
  | "reverse-resolver-unavailable"
  | "connect-delete-failed"
  | "unexpected-throw"

export class ConnectBackReceiver {
  constructor(
    private readonly issued: IssuedConnectLookup,
    private readonly resolver: XmtpReverseResolver,
    private readonly contacts: ConnectBackContacts,
    private readonly connect: HandshakeConnectDeleter,
    private readonly logger: ConnectBackReceiverLogger = noopLogger,
  ) {}

  async process(input: ConnectBackInput): Promise<ConnectBackStatus> {
    try {
      return await this.run(input)
    } catch (cause) {
      // The pipeline is designed so every checked path returns a discriminated
      // status. This catch is a safety net for the genuinely unexpected (e.g. a
      // store read throw). Surface as a defer so the driver retries rather than
      // silently burning the match.
      this.logger.warn("[ConnectBackReceiver] unexpected throw", {
        cause: describeCause(cause),
      })
      return { status: "deferred", reason: "unexpected-throw" }
    }
  }

  private async run(input: ConnectBackInput): Promise<ConnectBackStatus> {
    const { uuid, senderXmtpAddress, ownXmtpAddress } = input

    // No authenticated sender → cannot attribute the add. Terminal, no add.
    if (!senderXmtpAddress) {
      return accepted(false)
    }

    // Self-sent connect-back (own DM) → ignore. Terminal, no add.
    if (ownXmtpAddress && senderXmtpAddress.toLowerCase() === ownXmtpAddress.toLowerCase()) {
      return accepted(false)
    }

    // 1. Local match. No entry → unknown UUID (never issued here, or reinstall
    //    lost the store). Graceful no-add; cursor advances so we don't re-loop.
    const record = await this.issued.lookup(uuid)
    if (!record) {
      return accepted(false)
    }

    // 2. Reverse-resolve the sender for display. `null` (404) is the COMMON
    //    tag-less case — proceed handle-only. Only a THROW (5xx / network)
    //    defers; deleting the connect before we've confirmed the add would orphan
    //    state, so we hold the line and retry next poll.
    let resolved: { tag: string; l2: string } | null
    try {
      resolved = await this.resolver.resolveByXmtp(senderXmtpAddress)
    } catch (cause) {
      this.logger.warn("[ConnectBackReceiver] reverse resolver threw", {
        senderXmtpAddress,
        cause: describeCause(cause),
      })
      return { status: "deferred", reason: "reverse-resolver-unavailable" }
    }

    // 3. Add the scanner. Idempotent: `addOrMergeContact` no-ops on ANY
    //    duplicate identity (address / tag / name) and never throws on a dup.
    //    Tag-less (404) scanners are added handle-only, keyed on their XMTP
    //    address so a later reverse-resolution can enrich them.
    //
    //    Defense-in-depth: after the idempotent fix this should be unreachable,
    //    but a future storage error (or a regression) must NEVER re-loop a
    //    permanent add conflict. So ANY add throw → TERMINAL `accepted(false)`
    //    (not `deferred`): we couldn't add, but re-presenting the connect-back
    //    every poll would burn the budget without ever succeeding.
    const contact = buildContact(senderXmtpAddress, resolved)
    try {
      await this.contacts.addOrMergeContact(contact)
    } catch (cause) {
      this.logger.warn("[ConnectBackReceiver] addOrMergeContact threw — terminal no-add", {
        senderXmtpAddress,
        cause: describeCause(cause),
      })
      return accepted(false)
    }

    // 4. Revoke the connect (single-use) and clear the local ledger entry. Delete
    //    is idempotent server-side: an already-gone connect (404) is success — so a
    //    partial-failure replay (add-ok-then-remove-failed → re-poll → dup no-op
    //    add → delete 404 = success → remove) drains cleanly. Only a transient /
    //    network delete error defers; the local entry is kept so the retry can
    //    re-attempt the revoke.
    try {
      await this.connect.delete(record.handle, record.deletionKey)
    } catch (cause) {
      // A 403 (ConnectDeleteForbiddenError) is a PERMANENT bad-proof failure: the
      // stored deletion key is corrupt/wrong, so re-presenting it will 403
      // forever. The contact WAS added (step 3), so this is terminal-success —
      // we can't revoke the connect programmatically, but the server TTL backstops
      // it. Drop the local ledger entry too: the mapping is useless if the key
      // is corrupt, and keeping it would only re-trigger the same doomed delete.
      if (cause instanceof ConnectDeleteForbiddenError) {
        this.logger.warn("[ConnectBackReceiver] connect delete forbidden (403) — terminal, TTL backstop", {
          handle: record.handle,
          cause: describeCause(cause),
        })
        await this.issued.remove(uuid)
        return accepted(true)
      }
      // Transient / network error → defer. The local entry is kept so the retry
      // can re-attempt the revoke.
      this.logger.warn("[ConnectBackReceiver] connect delete failed", {
        handle: record.handle,
        cause: describeCause(cause),
      })
      return { status: "deferred", reason: "connect-delete-failed" }
    }

    await this.issued.remove(uuid)

    // 5. Optional consent bump — best-effort, never blocks the terminal status.
    if (this.contacts.allowConsent) {
      try {
        await this.contacts.allowConsent(senderXmtpAddress)
      } catch (cause) {
        this.logger.warn("[ConnectBackReceiver] allowConsent failed", {
          cause: describeCause(cause),
        })
      }
    }

    return accepted(true)
  }
}

/**
 * Build the contact row for the scanner. When the gateway resolved a tag we use
 * the L2 address + tag (the same shape as a verified L2 contact). When it
 * returned `null` (tag-less scanner) we fall back to an XMTP-address-keyed
 * handle-only row so the contact still lands and can be enriched later.
 */
function buildContact(
  senderXmtpAddress: string,
  resolved: { tag: string; l2: string } | null,
): Contact {
  if (resolved) {
    return {
      name: resolved.tag,
      address: resolved.l2,
      addressKind: "aztec-l2",
      tag: resolved.tag,
      verified: true,
      provenance: "qr-scan",
    }
  }
  // Tag-less (404): no L2 tag yet. Key the row on the XMTP address so the add
  // is still idempotent and a later reverse-resolution can upgrade it. The
  // sender address is a 20-byte Ethereum/XMTP-format handle — NOT a 32-byte L2
  // address — so it is stored under the provisional `"xmtp-handle"` kind, never
  // `"aztec-l2"`. Storing it as `"aztec-l2"` would (a) make a later real-L2 add
  // string-mismatch and create a DUPLICATE row, and (b) break payment routing
  // that branches on `aztec-l2`. This is a provisional handle-only contact
  // pending v5 enrichment.
  return {
    name: senderXmtpAddress,
    address: senderXmtpAddress,
    addressKind: "xmtp-handle",
    provenance: "qr-scan",
  }
}

function accepted(added: boolean): ConnectBackStatus {
  return { status: "accepted", added }
}

function describeCause(cause: unknown): string {
  if (cause instanceof Error) return `${cause.name}: ${cause.message}`
  return String(cause)
}
