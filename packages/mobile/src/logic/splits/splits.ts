import type { SplitFailure } from "@obsidion/mobile-engine/protocol"
import type { Lookup } from "../contacts/contacts.ts"
import { failureWords, type FailureCopy } from "../failure/failure.ts"
import { fill } from "../fill/fill.ts"

/**
 * A split's failed command in words: which @tag lost its account, as the web's `unregistered` names
 * it, else the app's words for its code, else the web's `line`.
 */
export const splitFailureWords = (
  failure: SplitFailure,
  line: string,
  words: FailureCopy,
  unregistered: string,
) =>
  failure.code === "contact.unregistered" && failure.data?.tag
    ? fill(unregistered, { tag: failure.data.tag })
    : failure.code
    ? failureWords({ code: failure.code }, { ...words, fallback: line })
    : line

/** What shows under the split form's name field for what is typed, besides the contacts it matches. */
export type AddHint = { kind: "looking" } | { kind: "found"; tag: string } | { kind: "notFound" }

/**
 * Whom the registry names for what is typed, as the web's split form shows it. A plain name is
 * looked up quietly: only a tag the registry finds shows. A @tag shows its search too, while none
 * of the `matches` contacts it matches shows, as the web's `searchShows`. A payer who hasn't
 * upgraded can be added, as on the web.
 */
export function addHint(
  typed: string,
  lookup: Lookup,
  listed: (tag: string) => boolean,
  matches: number,
): AddHint | undefined {
  const asTag = typed.trim().startsWith("@")
  if (lookup.kind === "add-offer" || lookup.kind === "not-upgraded")
    return listed(lookup.tag) ? undefined : { kind: "found", tag: lookup.tag }
  if (!asTag || matches > 0) return undefined
  if (lookup.kind === "looking-up") return { kind: "looking" }
  if (lookup.kind === "not-found") return { kind: "notFound" }
  return undefined
}

/** `text` cut at a whole character to `max` UTF-8 bytes, the most a split's note or name holds. */
export function cutToBytes(text: string, max: number): string {
  const encoder = new TextEncoder()
  let left = max
  let end = 0
  for (const char of text) {
    left -= encoder.encode(char).length
    if (left < 0) break
    end += char.length
  }
  return text.slice(0, end)
}

/** Stable row keys for the split form's places across renames and mid-list removals. */
export interface PlaceKeyState {
  ids: readonly number[]
  next: number
  pendingRemoves: readonly { index: number }[]
}

export const NO_PLACE_KEYS: PlaceKeyState = { ids: [], next: 0, pendingRemoves: [] }

/** Purely reconciles stable row keys with `count`, splicing out indices queued by Remove in custom mode. */
export function syncPlaceKeys(state: PlaceKeyState, count: number, custom: boolean): PlaceKeyState {
  if (!custom) {
    if (count === state.ids.length && state.pendingRemoves.length === 0) return state
    const ids = [...state.ids]
    let next = state.next
    while (ids.length < count) ids.push(next++)
    if (ids.length > count) ids.length = count
    return { ids, next, pendingRemoves: [] }
  }
  if (count === state.ids.length) return state
  const ids = [...state.ids]
  let next = state.next
  if (count > ids.length) {
    while (ids.length < count) ids.push(next++)
    return { ids, next, pendingRemoves: [] }
  }
  const pendingRemoves = [...state.pendingRemoves]
  while (ids.length > count) {
    const removed = pendingRemoves.shift()?.index
    const at = removed !== undefined && removed < ids.length ? removed : ids.length - 1
    ids.splice(at, 1)
  }
  return { ids, next, pendingRemoves }
}
