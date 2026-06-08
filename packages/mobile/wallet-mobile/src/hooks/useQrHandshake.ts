import { useCallback, useRef, useState } from "react"
import { useRouter } from "expo-router"
import { HandshakeBlobService, CONNECT_BACK_VERSION } from "@obsidion/sdk"
import { ContactStorage } from "@obsidion/front-core"
import { NETWORK, PAYLINK_STORAGE_URL } from "../config"
import { XmtpClientManager } from "../backend/xmtp/XmtpClientManager"
import { getDeviceId } from "../utils/deviceId"
import {
  ERR_SCAN_IN_FLIGHT,
  runQrHandshake,
  withReentrancyGuard,
  type QrHandshakeResult,
  type ReentrancyGuard,
} from "./useQrHandshake.core"

export {
  runQrHandshake,
  buildScannedContact,
  navigateIdFor,
  isSupportedBlobVersion,
  mapResolveError,
  ERR_CODE_USED,
  ERR_CODE_EXPIRED,
  ERR_INVALID,
  type QrHandshakeResult,
  type QrHandshakeDeps,
} from "./useQrHandshake.core"

/**
 * useQrHandshake — the scanner-side of the QR / link contact handshake (plan:
 * docs/plans/2026-06-05-001-feat-qr-contact-handshake-plan.md, Unit 8).
 *
 * On scan we try `parseBlobLink` FIRST (inside `runQrHandshake`); only a
 * non-blob payload falls back to the legacy bare-tag `openTag` add path. For a
 * handshake link we fetch + decrypt the blob, validate its version, ignore
 * self-scans, add the sharer to contacts (provenance `"qr-scan"`), kick off a
 * fire-and-forget XMTP connect-back, and navigate to the new contact's chat.
 *
 * Blocking vs fire-and-forget:
 *   • The blob fetch + decrypt + add MUST complete before we navigate (the
 *     contact isn't added otherwise) — `scan()` awaits them and exposes a
 *     `busy` flag the screen layers an inline loader over.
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

export interface UseQrHandshakeArgs {
  /** Own tag (used only for the legacy bare-tag self-scan guard). */
  ownTag?: string
  /** Own L2 address (self-scan guard for the blob path). */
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

export interface UseQrHandshakeState {
  /** True while the blob fetch + decrypt + add is in flight — drive a loader. */
  busy: boolean
  /** Process one scanned payload. Resolves with the terminal result. */
  scan: (payload: string) => Promise<QrHandshakeResult>
}

export function useQrHandshake({
  ownTag,
  ownL2Address,
  onBareTag,
  onError,
}: UseQrHandshakeArgs): UseQrHandshakeState {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  // SYNCHRONOUS re-entrancy guard (a mutable ref cell). A native camera can
  // fire `onScanResult` twice in the same event-loop turn — before a `busy`
  // re-render lands — so the async `busy` state can't gate it. `useState`
  // `busy` stays for the UI spinner (a different purpose).
  const guardRef = useRef<ReentrancyGuard>({ inFlight: false })

  const scan = useCallback(
    async (payload: string): Promise<QrHandshakeResult> => {
      const result = await withReentrancyGuard(guardRef.current, async () => {
        const ownXmtpHandle = XmtpClientManager.getInstance().getState().xmtpAddress
        // Stable per-install id (≥8 chars, satisfies the server's
        // deviceIdSchema). resolve() doesn't send a deviceId today, but a valid
        // one keeps the latent <8-char `"scanner"` issue from biting if it does.
        const deviceId = await getDeviceId()
        const service = new HandshakeBlobService(
          deviceId,
          undefined,
          PAYLINK_STORAGE_URL || undefined,
        )
        const contacts = ContactStorage.get()

        setBusy(true)
        try {
          return await runQrHandshake(payload, {
            resolve: (handle, key) => service.resolve(handle, key),
            addOrMergeContact: (entry) => contacts.addOrMergeContact(entry),
            sendConnectBack: (peer, content) =>
              XmtpClientManager.getInstance().sendConnectBack(peer, content),
            connectBackVersion: CONNECT_BACK_VERSION,
            ownXmtpHandle: ownXmtpHandle ?? undefined,
            ownL2Address,
            log: (msg, ...args) => console.log(msg, ...args),
          })
        } finally {
          setBusy(false)
        }
      })

      switch (result.kind) {
        case "not-a-blob": {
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
        case "error":
          // A duplicate same-tick scan that the re-entrancy guard short-
          // circuited is a silent no-op — never surface it to the user.
          if (result.message === ERR_SCAN_IN_FLIGHT) break
          if (onError) onError(result.message)
          else console.warn("[useQrHandshake]", result.message)
          break
      }

      return result
    },
    [router, ownTag, ownL2Address, onBareTag, onError],
  )

  return { busy, scan }
}
