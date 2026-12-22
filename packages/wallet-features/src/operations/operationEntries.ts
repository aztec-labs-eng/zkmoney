import { isSponsorshipRefusal } from "@obsidion/core/errors"
import type { OperationRecord } from "@obsidion/front-core/headless"
import { errorCatalog } from "../errorCatalog"
import { flowCopy } from "./operationCopy"

const PREFIX = "operation:"

export function operationIdOf(entryId: string): string | undefined {
  return entryId.startsWith(PREFIX) ? entryId.slice(PREFIX.length) : undefined
}

export interface FailureWords {
  interrupted(flow: string): string | undefined
}

function failureText(
  record: OperationRecord,
  copy: ReturnType<typeof flowCopy>,
  words: FailureWords,
): string {
  const code = record.failure?.code
  const named = record.cause === undefined && copy.describeFailure?.(code)
  if (named) return named
  if (isSponsorshipRefusal(code)) return `${record.summary}. ${errorCatalog[code].words}`
  const caused =
    record.cause &&
    ((record.cause === "interrupted" && words.interrupted(record.flow)) ||
      copy.causes[record.cause])
  return `${record.summary}. ${caused || copy.thrown}`
}

export function listsEnding(record: OperationRecord): boolean {
  const copy = flowCopy(record.flow)
  if (record.endedAt === undefined || copy.outcome === "record") return false
  if (record.state === "failed" && record.cause && copy.causes[record.cause] === null) return false
  return record.state !== "settled" || !!copy.settled
}

export function operationText(
  record: OperationRecord,
  words: FailureWords,
): { title: string; description: string } {
  const copy = flowCopy(record.flow)
  return record.state === "settled"
    ? { title: copy.settled ?? "", description: record.summary }
    : { title: copy.failed, description: failureText(record, copy, words) }
}
