import { bestEffort } from "@obsidion/core/errors"

export type ScanDestination = { to: string; state?: { searchTag: string } }
export type ScanErrorCode =
  | "empty"
  | "ownCode"
  | "connectInvalid"
  | "connectLinkInvalid"
  | "payLinkInvalid"
  | "ownTag"
  | "addressInvalid"
  | "ownAddress"
  | "addressUnsaved"
  | "unsupported"
  | "unreadable"
  | "locked"
  | "closed"
export type ScanResult =
  | { kind: "destination"; destination: ScanDestination }
  | { kind: "error"; code: ScanErrorCode }

export interface ScanHandoffInputs {
  resolve: (text: string) => Promise<ScanResult>
  stopCamera: () => void
  onDestination: (destination: ScanDestination) => void
  onError: (code: ScanErrorCode) => void
  onBusy: (busy: boolean) => void
}

/**
 * One scanner opening accepts one destination, shared by frames and manual submission. It takes
 * submissions from `start` until `dispose` or the abort.
 */
export function createScanHandoff(latest: () => ScanHandoffInputs) {
  let disposed = true
  let busy = false
  let handedOff = false
  const dispose = () => {
    disposed = true
    latest().stopCamera()
  }
  return {
    start(signal: AbortSignal) {
      disposed = false
      signal.addEventListener("abort", dispose, { once: true })
    },
    async submit(text: string): Promise<void> {
      if (disposed || busy || handedOff) return
      busy = true
      latest().stopCamera()
      latest().onBusy(true)
      const result: ScanResult = (await bestEffort(
        "scan.unresolved",
        (async () => latest().resolve(text))(),
      )) ?? { kind: "error", code: "unreadable" }
      if (disposed) return
      busy = false
      if (result.kind === "destination") handedOff = true
      latest().onBusy(false)
      if (result.kind === "error") latest().onError(result.code)
      else latest().onDestination(result.destination)
    },
    dispose,
  }
}
