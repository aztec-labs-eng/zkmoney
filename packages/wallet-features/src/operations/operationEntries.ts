/**
 * An ended operation as the notifications panel lists it, read straight off the record: nothing is
 * written for it, so the list follows the store and the active scope with nothing to reconcile.
 */
import { isSponsorshipRefusal } from "@obsidion/core/errors"
import type { OperationRecord } from "@obsidion/front-core/headless"
import { errorCatalog } from "../errorCatalog"
import { flowCopy } from "./operationCopy"

const PREFIX = "operation:"

/** The operation an entry stands for; undefined for any other entry. */
export function operationIdOf(entryId: string): string | undefined {
  return entryId.startsWith(PREFIX) ? entryId.slice(PREFIX.length) : undefined
}

/**
 * The words an ended operation's failure takes from other domains, which each front passes: the
 * activity row's own tab-close text and a refusal the flow's own domain names.
 */
export interface FailureWords {
  /** The activity row's tab-close text, for a flow whose row writes one. */
  interrupted(flow: string): string | undefined
  /** A thrown failure the flow's own domain names, such as a claim outside its window. */
  named(flow: string, error: string): string | undefined
}

function failureText(
  record: OperationRecord,
  copy: ReturnType<typeof flowCopy>,
  words: FailureWords,
): string {
  if (record.error !== undefined) {
    const named = copy.describeError?.(record.error) ?? words.named(record.flow, record.error)
    if (named) return named
  }
  const code = record.failure?.code
  if (isSponsorshipRefusal(code)) return `${record.summary}. ${errorCatalog[code].words}`
  const caused =
    record.cause &&
    ((record.cause === "interrupted" && words.interrupted(record.flow)) ||
      copy.causes[record.cause])
  return `${record.summary}. ${caused || copy.thrown}`
}

/**
 * Whether the panel lists the operation's ending: not while it runs, not for a flow whose own
 * record's rows report it, and not where there is nothing to say.
 */
export function listsEnding(record: OperationRecord): boolean {
  const copy = flowCopy(record.flow)
  if (record.endedAt === undefined || copy.outcome === "record") return false
  // A cause the flow declares as `null` is not news: the next load takes it up again.
  if (record.state === "failed" && record.cause && copy.causes[record.cause] === null) return false
  return record.state !== "settled" || !!copy.settled
}

/** The ended operation's words, with what other domains say of its failure. */
export function operationText(
  record: OperationRecord,
  words: FailureWords,
): { title: string; description: string } {
  const copy = flowCopy(record.flow)
  return record.state === "settled"
    ? { title: copy.settled ?? "", description: record.summary }
    : { title: copy.failed, description: failureText(record, copy, words) }
}
