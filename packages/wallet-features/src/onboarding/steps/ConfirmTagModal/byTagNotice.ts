import copy from "./ConfirmTagModal.copy"

/** What a typed tag came to, shown under the field: a row it duplicates, or what the L1 read said. */
export type ByTagNotice =
  | { kind: "listed"; tag: string }
  | { kind: "notFound"; tag: string }
  | { kind: "reserved"; tag: string }
  | { kind: "staleRollup"; tag: string }
  | { kind: "noKeyInstalled"; tag: string }
  | { kind: "unreadable"; tag: string }
  | { kind: "inconclusive"; tag: string }
  | { kind: "lookupFailed"; tag: string }

/** The words under the field for what a typed tag came to. */
export function noticeText(notice: ByTagNotice): string {
  return copy.notice[notice.kind](notice.tag)
}
