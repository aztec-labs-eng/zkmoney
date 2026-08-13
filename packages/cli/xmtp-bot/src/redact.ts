/**
 * An RPC endpoint can carry an API key in its path, query or userinfo, and this CLI supports
 * operators supplying their own. Host plus a short digest keeps the diagnostic value — which
 * provider, and whether two runs used the same endpoint — without printing the credential.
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
 * Scrub URLs out of text whose shape we do not control — chiefly library errors.
 *
 * Biased toward confidentiality over fidelity: the run stops only at whitespace, a double quote or a backtick, so a
 * trailing `)` or `,` is absorbed into the match rather than ending it. Ending on punctuation is
 * what leaves `b?key=SECRET` behind when a URL contains a paren or sits inside brackets, and a
 * mangled diagnostic is a far cheaper mistake than a leaked key. `ws`/`wss` are included because a
 * keyed websocket endpoint is the same credential.
 */
export function scrubUrls(text: string): string {
  return text.replace(/\b(?:https?|wss?):\/\/[^\s"`]+/gi, (url) => redactUrl(url.replace(/['").,;\]}]+$/, "")))
}

/**
 * Scrub every string leaf, then serialize.
 *
 * Scrubbing the SERIALIZED form corrupts it: the matcher runs past JSON's escaped `\"`, consuming
 * the backslash before stopping at the quote, and leaves an unescaped quote that `JSON.parse`
 * rejects. Sanitizing leaves first means `JSON.stringify` re-escapes whatever the scrubber produced.
 */
export function stringifyScrubbed(value: unknown): string {
  return JSON.stringify(value, (_k, v) => (typeof v === "string" ? scrubUrls(v) : v))
}

/**
 * Route this process's own output through the scrubber.
 *
 * Covers `console.*`, direct writes and any library logging on the main thread — a sink-level guard
 * in `log.ts` sees none of those. Installed on the direct-entry path only, so importing the CLI
 * leaves global state alone.
 *
 * It does NOT cover a worker-thread transport. Aztec's logger runs Pino in a worker writing
 * straight to fd 2, which no main-thread patch can reach, so a keyed AZTEC NODE url still reaches
 * the terminal through `foundation:retry`. That is pre-existing — the CLI has always handed that URL
 * to `createAztecNodeClient` — and closing it means configuring Aztec's logger or refusing a keyed
 * node URL outright, neither of which belongs in a config-profile change. Keep keys out of
 * `AZTEC_NODE_URL`; the L1 RPC, which is the endpoint this stack made env-preferred, is unaffected.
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
