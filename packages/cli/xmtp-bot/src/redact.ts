/**
 * An RPC endpoint can carry an API key in its path, query or userinfo. Host plus a short digest
 * keeps the diagnostic value without printing the credential.
 */

import { createHash } from "node:crypto"

export function redactUrl(url: string | undefined): string {
  if (!url) return "(unset)"
  const digest = createHash("sha256").update(url).digest("hex").slice(0, 8)
  try {
    // `host` excludes userinfo, so `https://user:key@h/p` reduces to `h`.
    return `${new URL(url).host} (${digest})`
  } catch {
    return `(unparseable) (${digest})`
  }
}

/**
 * Scrub URLs out of text whose shape we do not control. Biased toward confidentiality over
 * fidelity: the match stops only at whitespace/quote/backtick, absorbing trailing punctuation —
 * stopping on punctuation is what leaves `b?key=SECRET` behind. A mangled diagnostic is far
 * cheaper than a leaked key; `ws`/`wss` count too.
 */
export function scrubUrls(text: string): string {
  return text.replace(/\b(?:https?|wss?):\/\/[^\s"`]+/gi, (url) => redactUrl(url.replace(/['").,;\]}]+$/, "")))
}

/**
 * Scrub every string leaf, THEN serialize — scrubbing the serialized form runs past JSON's
 * escaped `\"` and leaves an unescaped quote `JSON.parse` rejects.
 */
export function stringifyScrubbed(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) =>
    typeof v === "string" ? scrubUrls(v) : typeof v === "bigint" ? v.toString() : v,
  )
}

/**
 * Route this process's own output through the scrubber — covers `console.*` and main-thread
 * library logging, which a sink-level guard in `log.ts` never sees. Installed on the direct-entry
 * path only. NOT covered: Aztec's Pino worker writes straight to fd 2, so a keyed AZTEC_NODE_URL
 * still hits the terminal — keep keys out of `AZTEC_NODE_URL`.
 */
export function installOutputScrubber(): void {
  for (const stream of [process.stdout, process.stderr] as const) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the two write overloads are
    // not expressible in a single forwarding signature.
    const write = stream.write.bind(stream) as (...args: any[]) => boolean
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    stream.write = ((chunk: any, ...rest: any[]) => {
      // Buffers too: `process.stdout.write(Buffer.from(url))` bypasses a string-only guard.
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
