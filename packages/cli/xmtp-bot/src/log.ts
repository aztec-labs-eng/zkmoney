import { scrubUrls, stringifyScrubbed } from "./redact.ts"

type Level = "info" | "warn" | "error" | "debug"

const jsonMode = process.env.XMTP_BOT_JSON === "1"

/**
 * Every line goes through here, which is the only place that covers callers we have not written
 * yet. An RPC endpoint may carry an API key, and viem puts the whole transport URL into an error's
 * message and stack — so a plain `log.error(err.message)` in any catch would print it. Scrubbing at
 * the sink means no call site has to remember.
 */
function emit(level: Level, msg: string, ctx?: Record<string, unknown>): void {
  msg = scrubUrls(msg)
  if (jsonMode) {
    const line = stringifyScrubbed({ t: new Date().toISOString(), level, msg, ...ctx })
    const sink = level === "error" || level === "warn" ? process.stderr : process.stdout
    sink.write(line + "\n")
    return
  }
  const prefix = `[${level}]`
  const ctxStr = ctx ? " " + stringifyScrubbed(ctx) : ""
  const sink = level === "error" || level === "warn" ? process.stderr : process.stdout
  sink.write(`${prefix} ${msg}${ctxStr}\n`)
}

export const log = {
  info: (msg: string, ctx?: Record<string, unknown>) => emit("info", msg, ctx),
  warn: (msg: string, ctx?: Record<string, unknown>) => emit("warn", msg, ctx),
  error: (msg: string, ctx?: Record<string, unknown>) => emit("error", msg, ctx),
  debug: (msg: string, ctx?: Record<string, unknown>) => {
    if (process.env.XMTP_BOT_DEBUG === "1") emit("debug", msg, ctx)
  },
  raw: (obj: Record<string, unknown>) => {
    process.stdout.write(stringifyScrubbed(obj) + "\n")
  },
}
