import { isClaimAttemptsExhausted, isClaimConflict } from "@obsidion/front-core"

const errorSummary = (err: unknown): string => {
  if (!(err instanceof Error)) return ""
  const short = (err as { shortMessage?: unknown }).shortMessage
  const line = (typeof short === "string" ? short : err.message).split("\n")[0].trim()
  return line.replace(/\.$/, "")
}

const withCause = (lead: string, err: unknown): string => {
  const cause = errorSummary(err)
  return `${lead}${cause ? `. ${cause}` : ""}. Try again.`
}

export const passkeyErrorMessage = (err: unknown): string => {
  if (err instanceof Error && err.name === "NotAllowedError") {
    return "The passkey prompt was closed before it finished. Nothing was created. Try again when you're ready."
  }
  return withCause("Couldn't create your passkey", err)
}

export const enterErrorMessage = (err: unknown): string => {
  if (err instanceof Error && err.name === "NotAllowedError") {
    return "The passkey prompt was closed before it finished. Try again when you're ready."
  }
  return withCause("Couldn't enter with your passkey", err)
}

const clearsAt = (untilSeconds: number | undefined, nowMs: number): string => {
  const untilMs = untilSeconds === undefined ? NaN : untilSeconds * 1000
  if (!(untilMs > nowMs)) return "within an hour"
  return `at ${new Date(untilMs).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
}

/** `tag` is the name the claim was for, `until` the reservation deadline in seconds. */
export const claimErrorMessage = (
  err: unknown,
  hints: { tag?: string; until?: number; nowMs?: number } = {},
): string => {
  const { tag, until, nowMs = Date.now() } = hints
  // The attempts budget is per (device, name) and outlives the reservation, so retrying is futile.
  if (isClaimAttemptsExhausted(err)) {
    const on = tag ? ` on @${tag}` : ""
    return `This device has used up its claim attempts${on}. Pick a different tag to carry on.`
  }
  if (isClaimConflict(err)) {
    return `Couldn't claim your tag. An earlier reservation for it is still active under a different account. It clears ${clearsAt(
      until,
      nowMs,
    )}. Try again after that.`
  }
  return withCause("Couldn't claim your tag", err)
}
