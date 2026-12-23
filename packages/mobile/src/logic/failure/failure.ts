import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { sentences } from "../fill/fill.ts"

/** A failure's tile: its title, a line that says what to do, and its tone. */
export interface FailureTile {
  title: string
  body?: string
  /** `bad` for a fault, `warn` for a wait or what can be tried again, `neutral` for a result. */
  tone: "bad" | "warn" | "neutral"
}

/** A failure's words: a tile's, or a sentence or two, whose first sentence makes the title. */
export type FailureText = string | (Omit<FailureTile, "tone"> & Partial<Pick<FailureTile, "tone">>)

export interface FailureCopy {
  /** By `WalletError` code. */
  byCode: Record<string, FailureText>
  /** A request to the network got no answer, whatever its code. */
  unreachable: FailureText
  fallback: FailureText
}

const chosen = ({ code, refusal, unreachable }: EngineFailure, copy: FailureCopy): FailureText =>
  refusal?.message ?? (unreachable ? copy.unreachable : copy.byCode[code] ?? copy.fallback)

/**
 * A failure in the app's words. A passkey refusal brings the wallet's own, shown as they are, and a
 * network that did not answer says so before its code.
 */
export const failureWords = (failure: EngineFailure, copy: FailureCopy) => {
  const text = chosen(failure, copy)
  return typeof text === "string" ? text : sentences(text.title, text.body)
}

/** A failure's tile. Plain words split after their first sentence, and a fault is red. */
export function failureTile(failure: EngineFailure, copy: FailureCopy): FailureTile {
  const text = chosen(failure, copy)
  return typeof text === "string" ? { ...splitWords(text), tone: "bad" } : { tone: "bad", ...text }
}

/**
 * A caller's own words for a failure as a tile: red, or amber when the network did not answer, unless
 * `tone` says otherwise.
 */
export const wordsTile = (
  words: string,
  failure: EngineFailure,
  tone?: FailureTile["tone"],
): FailureTile => ({ ...splitWords(words), tone: tone ?? (failure.unreachable ? "warn" : "bad") })

/** Whether a tile offers Report: a fault's, red itself or by its code; not a wait's or a result's. */
export const offersReport = (failure: EngineFailure, copy: FailureCopy, shown: FailureTile) =>
  shown.tone === "bad" || failureTile(failure, copy).tone === "bad"

/** How loud each tone is: a fault, then a wait or what can be tried again, then a result. */
const LOUDNESS: Readonly<Record<FailureTile["tone"], number>> = { bad: 0, warn: 1, neutral: 2 }

/**
 * The one tile a screen shows of several it could show at once, so two never tell the same trouble:
 * the loudest, and of two as loud, the first. What is absent counts for nothing.
 */
export function loudest<T extends Pick<FailureTile, "tone">>(
  tiles: readonly (T | false | null | undefined)[],
): T | undefined {
  let chosen: T | undefined
  for (const tile of tiles) {
    if (tile && (!chosen || LOUDNESS[tile.tone] < LOUDNESS[chosen.tone])) chosen = tile
  }
  return chosen
}

/** A sentence or two as a tile's title and line: the first sentence, without its full stop, then the rest. */
export function splitWords(words: string): Pick<FailureTile, "title" | "body"> {
  const [, first = words, rest] = /^(.+?[.!?])\s+(\S[\s\S]*)$/.exec(words.trim()) ?? []
  const title = first.replace(/\.$/, "")
  return rest ? { title, body: rest } : { title }
}

/** For a development build. A refusal's detail repeats its words, so its name stands in. */
export const debugText = ({ code, detail, refusal }: EngineFailure) =>
  refusal ? refusal.name : detail ? `${code}: ${detail}` : code
