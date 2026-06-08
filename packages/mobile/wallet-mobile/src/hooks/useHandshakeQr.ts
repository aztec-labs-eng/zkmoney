import { useCallback, useEffect, useRef, useState } from "react"
import { HandshakeBlobService } from "@obsidion/sdk"
import { IssuedBlobStorage } from "@obsidion/front-core"
import { asyncStorageAdapter } from "../platform"
import { NETWORK, PAYLINK_STORAGE_URL } from "../config"
import { XmtpClientManager } from "../backend/xmtp/XmtpClientManager"
import { getDeviceId } from "../utils/deviceId"
import { freshUuid, mintHandshakeQr } from "./useHandshakeQr.core"

export {
  BLOB_FORMAT_VERSION,
  freshUuid,
  mintHandshakeQr,
  type MintHandshakeQrDeps,
} from "./useHandshakeQr.core"

/**
 * useHandshakeQr — the generate-side of the QR / link contact handshake
 * (plan: docs/plans/2026-06-05-001-feat-qr-contact-handshake-plan.md, Unit 7).
 *
 * "Show my QR" mints a FRESH encrypted blob per display, uploads only the
 * ciphertext (+ a deletion-key commitment) to the extended `paylinkStorage`,
 * records the `uuid → { handle, deletionKey }` mapping locally, and renders
 * the `{name}.zk.money/blob#<handle>.<key>` link as the QR payload.
 *
 * The QR cannot render until the upload completes (the link carries the
 * server-assigned handle), so the hook exposes a small state machine the
 * screen layers over `NativeQRView`:
 *
 *   • `"minting"` — upload in flight; the screen shows a spinner in place of
 *     the QR. The sheet stays dismissable: closing mid-upload simply abandons
 *     the (still-uploading or uploaded-but-unscanned) blob to the server TTL —
 *     no explicit cleanup, and `record()` only runs on a confirmed upload so a
 *     dismissed-mid-upload sheet never leaves a dangling local record.
 *   • `"ready"` — `payload` holds the blob link; render the QR.
 *   • `"error"` — upload failed / offline; the screen shows retry copy and
 *     calls `retry()`.
 *
 * Single-use (decided): one fresh blob per display, redeemed once. We mint on
 * first show (and on explicit `retry`), not on every render.
 */

export type HandshakeQrStatus = "idle" | "minting" | "ready" | "error"

export interface HandshakeQrState {
  status: HandshakeQrStatus
  /** The QR payload (blob link) — set only in `"ready"`. */
  payload: string | null
  /** User-facing error copy — set only in `"error"`. */
  error: string | null
  /** Re-attempt a failed/aborted mint. */
  retry: () => void
}

export interface UseHandshakeQrArgs {
  /** Whether the QR sheet is presented — minting starts when this flips true. */
  visible: boolean
  /** The owner's tag (link `name`); `undefined`/empty → name-less link. */
  name: string | undefined
  /** Own L2 (Aztec) address, if readily available. */
  l2Address?: string
}

/**
 * React wrapper: mints a fresh blob the first time the sheet becomes visible
 * (and on `retry`), wiring the real `HandshakeBlobService` + `IssuedBlobStorage`
 * + own-XMTP handle. Resets to `idle` when the sheet closes so the next show
 * mints a new single-use code.
 */
export function useHandshakeQr({ visible, name, l2Address }: UseHandshakeQrArgs): HandshakeQrState {
  const [status, setStatus] = useState<HandshakeQrStatus>("idle")
  const [payload, setPayload] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Bumped to re-trigger a mint (retry). The effect keys off `visible` + this.
  const [attempt, setAttempt] = useState(0)
  // Guards against a stale async resolve writing into a re-opened sheet.
  const runIdRef = useRef(0)

  const retry = useCallback(() => setAttempt((n) => n + 1), [])

  useEffect(() => {
    if (!visible) {
      // Sheet closed — abandon any in-flight/uploaded blob to the server TTL
      // and reset so the next open mints a fresh single-use code.
      runIdRef.current++
      setStatus("idle")
      setPayload(null)
      setError(null)
      return
    }

    const runId = ++runIdRef.current
    setStatus("minting")
    setPayload(null)
    setError(null)

    void (async () => {
      try {
        const ownXmtpHandle = XmtpClientManager.getInstance().getState().xmtpAddress
        if (!ownXmtpHandle) {
          throw new Error("XMTP identity not ready")
        }
        // Stable per-install id for the server's per-device spam cap — keying
        // the cap on the rotating XMTP handle would let one install bypass it.
        const deviceId = await getDeviceId()
        const service = new HandshakeBlobService(
          deviceId,
          undefined,
          PAYLINK_STORAGE_URL || undefined,
        )
        const store = IssuedBlobStorage.get(asyncStorageAdapter)
        const link = await mintHandshakeQr({
          name: name || undefined,
          ownXmtpHandle,
          chain: NETWORK,
          l2Address,
          uuid: freshUuid,
          now: Date.now,
          create: (p) => service.create(p),
          record: (uuid, handle, deletionKey) => store.record(uuid, handle, deletionKey),
        })
        if (runIdRef.current !== runId) return // sheet re-opened / closed; discard
        setPayload(link)
        setStatus("ready")
      } catch (err) {
        if (runIdRef.current !== runId) return
        console.warn("[useHandshakeQr] mint failed", err)
        setError("Couldn't generate code — check your connection")
        setStatus("error")
      }
    })()
  }, [visible, attempt, name, l2Address])

  return { status, payload, error, retry }
}
