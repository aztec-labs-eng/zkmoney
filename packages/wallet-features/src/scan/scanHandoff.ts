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

interface HandoffOptions {
  resolve: (text: string) => Promise<ScanResult>
  stopCamera: () => void
  onDestination: (destination: ScanDestination) => void
  onError: (code: ScanErrorCode) => void
  onBusy: (busy: boolean) => void
}

/** One scanner opening accepts one destination, shared by frames and manual submission. */
export function createScanHandoff(options: HandoffOptions) {
  let disposed = false
  let busy = false
  let handedOff = false
  return {
    async submit(text: string): Promise<void> {
      if (disposed || busy || handedOff) return
      busy = true
      options.stopCamera()
      options.onBusy(true)
      let result: ScanResult
      try {
        result = await options.resolve(text)
      } catch {
        result = { kind: "error", code: "unreadable" }
      }
      if (disposed) return
      busy = false
      if (result.kind === "destination") handedOff = true
      options.onBusy(false)
      if (result.kind === "error") options.onError(result.code)
      else options.onDestination(result.destination)
    },
    dispose() {
      disposed = true
      options.stopCamera()
    },
  }
}
