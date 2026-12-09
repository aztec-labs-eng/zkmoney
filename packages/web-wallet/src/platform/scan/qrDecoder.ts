import { WalletError } from "@obsidion/core/errors"
import { within } from "@obsidion/front-core"

/** How long a frame's decode may take before the worker counts as hung and goes. */
const DECODE_TIMEOUT_MS = 10_000

export interface QrDecoder {
  decode(frame: ImageData): Promise<string | null>
  destroy(): void
}

/** The decoder dependencies load only when a camera session creates this worker. */
export function createQrDecoder(): QrDecoder {
  const worker = new Worker(new URL("./qrDecoder.worker.ts", import.meta.url), { type: "module" })
  let pending:
    | { resolve: (text: string | null) => void; reject: (error: Error) => void }
    | undefined
  let closed = false

  const destroy = () => {
    closed = true
    worker.terminate()
    pending?.reject(new WalletError("aborted", "QR decoder stopped"))
    pending = undefined
  }
  worker.onmessage = (event: MessageEvent<{ text: string | null; error?: boolean }>) => {
    const job = pending
    pending = undefined
    if (event.data.error) job?.reject(new WalletError("unknown", "Couldn't read the camera frame"))
    else job?.resolve(event.data.text)
  }
  worker.onerror = (event) => {
    event.preventDefault()
    destroy()
  }

  return {
    async decode(frame) {
      if (closed) throw new WalletError("aborted", "QR decoder stopped")
      if (pending) throw new WalletError("invariant", "QR decoder is busy")
      const answer = new Promise<string | null>((resolve, reject) => {
        pending = { resolve, reject }
        try {
          worker.postMessage({ data: frame.data, width: frame.width, height: frame.height }, [
            frame.data.buffer,
          ])
        } catch (error) {
          pending = undefined
          reject(error)
        }
      })
      try {
        return await within(answer, "QR decode", { ms: DECODE_TIMEOUT_MS })
      } catch (error) {
        if (error instanceof WalletError && error.code === "timeout") destroy()
        throw error
      }
    },
    destroy,
  }
}
