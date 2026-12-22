import copy from "./ConfirmTagModal.copy"

export type ByTagNotice =
  | { kind: "listed"; tag: string }
  | { kind: "notFound"; tag: string }
  | { kind: "reserved"; tag: string }
  | { kind: "staleRollup"; tag: string }
  | { kind: "noKeyInstalled"; tag: string }
  | { kind: "unreadable"; tag: string }
  | { kind: "inconclusive"; tag: string }
  | { kind: "lookupFailed"; tag: string }

export function noticeText(notice: ByTagNotice): string {
  return copy.notice[notice.kind](notice.tag)
}
