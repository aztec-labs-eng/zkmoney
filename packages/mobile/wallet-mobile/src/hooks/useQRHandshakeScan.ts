import { useCallback, useRef, useState } from "react"
import { useRouter } from "expo-router"
import { CONNECT_BACK_VERSION } from "@obsidion/sdk"
import {
  ContactStorage,
  PendingConnectBackStorage,
  TagValidationError,
  decodeInline,
} from "@obsidion/front-core"
import { asyncStorageAdapter } from "../platform"
import { XmtpClientManager } from "../backend/xmtp/XmtpClientManager"
import { resolveTagViaRegistry } from "../platform/oxide/registryTagResolution"
import {
  ERR_SCAN_IN_FLIGHT,
  runQRHandshakeScan,
  withReentrancyGuard,
  type QRHandshakeScanResult,
  type ReentrancyGuard,
} from "./useQRHandshakeScan.core"
import { logger } from "@obsidion/front-core"

export {
  runQRHandshakeScan,
  buildScannedContact,
  navigateIdFor,
  isSupportedConnectVersion,
  matchesRegistry,
  ERR_INVALID,
  ERR_TAG_MISMATCH,
  type QRHandshakeScanResult,
  type QRHandshakeScanDeps,
} from "./useQRHandshakeScan.core"

/**
 * useQRHandshakeScan — the scanner-side of the QR / link contact handshake
 *
 * On scan we try `parseConnectLink` FIRST (inside `runQRHandshakeScan`); only a
 * non-connect payload falls back to the legacy bare-tag `openTag` add path. For a
 * handshake link we decode the inline packet locally (no network), validate its
 * version, ignore self-scans, add the sharer to contacts when an L2 address is
 * available (provenance `"qr-scan"`), kick off a fire-and-forget XMTP
 * connect-back, and navigate to the new contact's chat. If the packet and
 * registry have no L2 address, we store a pending handshake row but do not
 * navigate to a payment chat until a real L2 identity arrives.
 *
 * Blocking vs fire-and-forget:
 *   • The decode + add MUST complete before we navigate (the contact isn't
 *     added otherwise) — `scan()` awaits them and exposes a `busy` flag the
 *     screen layers an inline loader over.
 *   • Only `sendConnectBack` is fire-and-forget; a `recipient-not-reachable`
 *     result (or any rejection) never errors the flow.
 *
 * Navigation destination: the scanned sharer's chat on the Payments tab via
 * `?openContactId=<navigateId>` (the same handoff the tx-detail → chat path
 * uses). The contact is added first, so the payments directory resolves it.
 *
 * `onBareTag` lets the caller wire the legacy fallback (it differs per entry
 * point: today both route to `/(tabs)/payments?openTag=<tag>`). Returning the
 * result also lets a caller short-circuit its own behaviour.
 */

export interface UseQRHandshakeScanArgs {
  /** Own tag (used only for the legacy bare-tag self-scan guard). */
  ownTag?: string
  /** Own L2 address (self-scan guard for the connect path). */
  ownL2Address?: string
  /**
   * Fallback for a non-handshake scan (a bare `{tag}.zk.money`). Receives the
   * parsed bare tag (or `null` for an unrecognised payload). Defaults to the
   * shared `payments?openTag=` handoff.
   */
  onBareTag?: (bareTag: string | null) => void
  /** User-facing error surface (e.g. `Alert.alert`). Defaults to `console.warn`. */
  onError?: (message: string) => void
}

export interface UseQRHandshakeScanState {
  /** True while the connect fetch + decrypt + add is in flight — drive a loader. */
  busy: boolean
  /** Process one scanned payload. Resolves with the terminal result. */
  scan: (payload: string) => Promise<QRHandshakeScanResult>
}

export function useQRHandshakeScan({
  ownTag,
  ownL2Address,
  onBareTag,
  onError,
}: UseQRHandshakeScanArgs): UseQRHandshakeScanState {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  // SYNCHRONOUS re-entrancy guard (a mutable ref cell). A native camera can
  // fire `onScanResult` twice in the same event-loop turn — before a `busy`
  // re-render lands — so the async `busy` state can't gate it. `useState`
  // `busy` stays for the UI spinner (a different purpose).
  const guardRef = useRef<ReentrancyGuard>({ inFlight: false })

  const scan = useCallback(
    async (payload: string): Promise<QRHandshakeScanResult> => {
      const result = await withReentrancyGuard(guardRef.current, async () => {
        const ownXmtpHandle = XmtpClientManager.getInstance().getState().xmtpAddress
        const contacts = ContactStorage.get()

        setBusy(true)
        try {
          return await runQRHandshakeScan(payload, {
            decodeInline: (packet) => decodeInline(packet),
            addOrMergeContact: (entry) => contacts.addOrMergeContact(entry),
            sendConnectBack: (peer, content) =>
              XmtpClientManager.getInstance().sendConnectBack(peer, content),
            // A failed send (peer offline at scan) is persisted to the outbox so
            // a later foreground/connectivity flush resends it — the mutual-add
            // isn't dropped.
            enqueueFailedConnectBack: (entry) =>
              PendingConnectBackStorage.get(asyncStorageAdapter).enqueue({
                uuid: entry.content.uuid,
                peerXmtp: entry.peerXmtp,
                content: entry.content,
              }),
            connectBackVersion: CONNECT_BACK_VERSION,
            ownXmtpHandle: ownXmtpHandle ?? undefined,
            ownL2Address,
            // Authoritative forward resolver — read the oxide Registry directly,
            // never the contact cache, so a previously-added malicious contact
            // can't "confirm" itself.
            verifyTag: async (tag) => {
              try {
                const r = await resolveTagViaRegistry(tag)
                // notFound + staleRollup → non-discoverable; the core proceeds
                // unverified (mirrors the legacy 404 → null). `xmtpAddress` has
                // no on-chain source now, so it degrades to undefined.
                if (r.status !== "resolved") return null
                return { l2Address: r.l2Address, xmtpAddress: undefined }
              } catch (e) {
                // An invalid claimed tag is non-discoverable, not transient.
                if (e instanceof TagValidationError) return null
                throw e // transport (RPC / network) → core fails open (proceeds unverified)
              }
            },
            log: (msg, ...args) => logger.log(msg, ...args),
          })
        } finally {
          setBusy(false)
        }
      })

      switch (result.kind) {
        case "not-a-connect": {
          // Legacy bare-tag handoff. Drop self-scans of the user's own tag.
          if (
            result.bareTag &&
            ownTag &&
            result.bareTag === ownTag.toLowerCase()
          ) {
            break
          }
          if (onBareTag) {
            onBareTag(result.bareTag)
          } else if (result.bareTag) {
            router.push({
              pathname: "/(tabs)/payments",
              params: { openTag: result.bareTag },
            })
          }
          break
        }
        case "self-scan":
          // Silent — scanning your own code is a no-op.
          break
        case "handshake":
          router.push({
            pathname: "/(tabs)/payments",
            params: { openContactId: result.navigateId },
          })
          break
        case "handshake-pending":
          // Successful mutual-add attempt, but we do not have a payment address
          // yet. Keep the pending row hidden from payment routing until a real
          // L2 identity arrives.
          break
        case "error":
          // A duplicate same-tick scan that the re-entrancy guard short-
          // circuited is a silent no-op — never surface it to the user.
          if (result.message === ERR_SCAN_IN_FLIGHT) break
          if (onError) onError(result.message)
          else logger.warn("[useQRHandshakeScan]", result.message)
          break
      }

      return result
    },
    [router, ownTag, ownL2Address, onBareTag, onError],
  )

  return { busy, scan }
}
