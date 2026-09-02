import { isClaimConflict } from "@obsidion/front-core"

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

export const claimErrorMessage = (
  err: unknown,
  untilSeconds?: number,
  nowMs: number = Date.now(),
): string =>
  isClaimConflict(err)
    ? `Couldn't claim your tag. An earlier reservation for it is still active under a different account. It clears ${clearsAt(
        untilSeconds,
        nowMs,
      )}. Try again after that.`
    : withCause("Couldn't claim your tag", err)
