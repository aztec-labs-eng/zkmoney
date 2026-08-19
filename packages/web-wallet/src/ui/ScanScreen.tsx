import { useEffect, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { Icon, TopNavIconButton } from "@obsidion/web-ds"
import { parseScannedTag } from "../lib/payTag"

type CameraState = "starting" | "active" | "denied" | "no-camera"

interface DetectedBarcode {
  rawValue: string
}
interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<DetectedBarcode[]>
}
type BarcodeDetectorCtor = new (opts: { formats: string[] }) => BarcodeDetectorLike

/**
 * Mobile-only full-screen tag scanner. Decodes with BarcodeDetector where the browser ships one;
 * a valid tag QR routes into paying that user via /payme/<tag>.
 */
export function ScanScreen({
  onClose,
  onShowMyCode,
}: {
  onClose: () => void
  onShowMyCode: () => void
}) {
  const navigate = useNavigate()
  const videoRef = useRef<HTMLVideoElement>(null)
  const trackRef = useRef<MediaStreamTrack | null>(null)
  const [camera, setCamera] = useState<CameraState>("starting")
  const [torchAvailable, setTorchAvailable] = useState(false)
  const [torchOn, setTorchOn] = useState(false)
  const [detectorMissing, setDetectorMissing] = useState(false)
  const [scanError, setScanError] = useState<string | null>(null)

  useEffect(() => {
    let stream: MediaStream | undefined
    let interval: ReturnType<typeof setInterval> | undefined
    let cancelled = false

    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCamera("no-camera")
        return
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" },
        })
      } catch (e) {
        const name = e instanceof DOMException ? e.name : ""
        setCamera(name === "NotAllowedError" || name === "SecurityError" ? "denied" : "no-camera")
        return
      }
      if (cancelled) {
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      const track = stream.getVideoTracks()[0] ?? null
      trackRef.current = track
      const caps = track?.getCapabilities?.() as
        | (MediaTrackCapabilities & { torch?: boolean })
        | undefined
      setTorchAvailable(!!caps?.torch)
      const video = videoRef.current
      if (video) {
        video.srcObject = stream
        await video.play().catch(() => {})
      }
      setCamera("active")

      const Detector = (window as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector
      if (!Detector) {
        setDetectorMissing(true)
        return
      }
      const detector = new Detector({ formats: ["qr_code"] })
      interval = setInterval(async () => {
        const v = videoRef.current
        if (!v || v.readyState < 2) return
        let raw: string | undefined
        try {
          raw = (await detector.detect(v))[0]?.rawValue
        } catch {
          return // detector hiccup — keep scanning
        }
        if (!raw) return
        const tag = parseScannedTag(raw)
        if (!tag) {
          setScanError("That QR code isn't a zk.money tag.")
          return
        }
        clearInterval(interval)
        onClose()
        navigate(`/payme/${encodeURIComponent(tag)}`)
      }, 350)
    }

    void start()
    return () => {
      cancelled = true
      if (interval) clearInterval(interval)
      stream?.getTracks().forEach((t) => t.stop())
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Unreadable frames just keep scanning; a decoded non-tag QR flashes the error, then resumes.
  useEffect(() => {
    if (!scanError) return
    const timer = setTimeout(() => setScanError(null), 2500)
    return () => clearTimeout(timer)
  }, [scanError])

  const toggleTorch = async () => {
    const next = !torchOn
    try {
      await trackRef.current?.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      })
      setTorchOn(next)
    } catch {
      /* torch rejected by the device — leave the state as-is */
    }
  }

  const notice =
    camera === "starting"
      ? "Starting camera…"
      : camera === "denied"
      ? "Camera access is blocked. Allow camera access in your browser settings to scan a tag."
      : camera === "no-camera"
      ? "No camera available on this device."
      : detectorMissing
      ? "This browser can't scan QR codes — show your QR code instead."
      : null

  return (
    <div
      className="wws-scan"
      role="dialog"
      aria-label="Scan a tag QR code"
      data-testid="scan-screen"
    >
      <video ref={videoRef} className="wws-scan__video" muted playsInline />
      <div className="wws-scan__top">
        <TopNavIconButton icon="x" ariaLabel="Close scanner" onClick={onClose} />
        {torchAvailable && (
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable wws-scan__flash"
            aria-label="Toggle flash"
            aria-pressed={torchOn}
            onClick={() => void toggleTorch()}
          >
            <FlashGlyph on={torchOn} />
          </button>
        )}
      </div>
      <div className="wws-scan__frame" aria-hidden />
      {notice && (
        <div className="wws-scan__notice" role="status">
          {notice}
        </div>
      )}
      {scanError && (
        <div className="wws-scan__error" role="alert">
          {scanError}
        </div>
      )}
      <div className="wws-scan__bottom">
        <span className="zkm-type-body-sm" style={{ color: "var(--text-secondary)" }}>
          Share @tag?
        </span>
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable wws-pillbtn"
          onClick={onShowMyCode}
        >
          Show my QR code
          <Icon name="qr-code" size={16} color="#fff" />
        </button>
      </div>
    </div>
  )
}

/** Lightning-bolt flash glyph — the icon registry has no flash icon. */
function FlashGlyph({ on }: { on: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M13 2 4.5 13.5H11L10 22l8.5-11.5H12L13 2Z"
        fill={on ? "#FFD764" : "none"}
        stroke="#fff"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  )
}
