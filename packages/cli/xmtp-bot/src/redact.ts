
import { createHash } from "node:crypto"

export function redactUrl(url: string | undefined): string {
  if (!url) return "(unset)"
  const digest = createHash("sha256").update(url).digest("hex").slice(0, 8)
  try {
    return `${new URL(url).host} (${digest})`
  } catch {
    return `(unparseable) (${digest})`
  }
}

export function scrubUrls(text: string): string {
  return text.replace(/\b(?:https?|wss?):\/\/[^\s"`]+/gi, (url) => redactUrl(url.replace(/['").,;\]}]+$/, "")))
}

export function stringifyScrubbed(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) =>
    typeof v === "string" ? scrubUrls(v) : typeof v === "bigint" ? v.toString() : v,
  )
}

export function installOutputScrubber(): void {
  for (const stream of [process.stdout, process.stderr] as const) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const write = stream.write.bind(stream) as (...args: any[]) => boolean
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    stream.write = ((chunk: any, ...rest: any[]) => {
      if (typeof chunk === "string") return write(scrubUrls(chunk), ...rest)
      if (chunk instanceof Uint8Array) {
        const [encodingOrCb] = rest
        const encoding = typeof encodingOrCb === "string" ? encodingOrCb : "utf8"
        return write(Buffer.from(scrubUrls(Buffer.from(chunk).toString(encoding as BufferEncoding)), encoding as BufferEncoding), ...rest)
      }
      return write(chunk, ...rest)
    }) as typeof stream.write
  }
}
