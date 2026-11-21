import type {
  ActivityItem,
  EngineFailure,
  EngineReply,
  TakeBackRefusal,
} from "@obsidion/mobile-engine/protocol"
import { figure, type Badge } from "../activity/activity.ts"
import { rowTime } from "../time/time.ts"
import { copy } from "./takeBack.copy.ts"

/** Taking back a link's funds: a cancel inside its refund window, a reclaim once it expires. */
export type TakeBack = NonNullable<Extract<ActivityItem, { kind: "paylink" }>["recovery"]>

/** What the sheet last asked of the page, and the link's badge at the time. */
export interface Tried {
  action: TakeBack
  label?: string
  /** The node took it. Else the chain refused it. */
  sent: boolean
}

/** Where a link's detail sheet stands on taking its funds back. */
export type TakeBackStep =
  | { name: "detail"; tried?: Tried; refusal?: { failure: EngineFailure; words: string } }
  | { name: "confirm"; failure?: EngineFailure }
  | { name: "working"; action: TakeBack; label?: string }

export const DETAIL: TakeBackStep = { name: "detail" }

/** A link this account made, which its sheet may offer to take back. */
const madeLink = (item: ActivityItem) =>
  item.kind === "paylink" && item.created ? item : undefined

/** Until the page moves the link's badge on, what the sheet last tried still stands. */
function standing(item: ActivityItem, step: TakeBackStep): Tried | undefined {
  const link = madeLink(item)
  if (!link || step.name !== "detail" || !step.tried) return undefined
  return step.tried.label === link.label ? step.tried : undefined
}

export interface TakeBackDetail {
  /** What the sheet offers: the page's `recovery`, unless the sheet just tried it. */
  offer?: TakeBack
  /** The badge in place of the link's own while the funds come back. */
  status?: Badge
  /** Under the rows: why the chain refused the take-back, with its failure, or that it is on its way. */
  note?: { words: string; failure?: EngineFailure }
  /** A take-back is on its way, so the link is no longer one to share. */
  sending: boolean
}

/** What a detail sheet shows of a link's take-back. */
export function takeBackDetail(item: ActivityItem, step: TakeBackStep): TakeBackDetail {
  const link = madeLink(item)
  const tried = standing(item, step)
  const refusal = step.name === "detail" ? step.refusal : undefined
  if (tried?.sent) {
    return {
      status: { label: copy.status[tried.action], tone: "pending" },
      note: { words: copy.sent },
      sending: true,
    }
  }
  return {
    ...(link?.recovery && !tried && { offer: link.recovery }),
    ...(refusal && { note: { words: refusal.words, failure: refusal.failure } }),
    sending: false,
  }
}

export interface ConfirmView {
  title: string
  explainer: string
  rows: (readonly [label: string, value: string])[]
  cta: string
}

/** The confirm step: what comes back, and the window it does so in. */
export function confirmView(item: ActivityItem, action: TakeBack, now: number): ConfirmView {
  const link = madeLink(item)
  const until = action === "cancel" ? link?.refundableUntil : link?.claimableUntil
  return {
    title: copy.action[action],
    explainer: copy.explainer[action],
    rows: [
      [copy.row.amount, figure(item)],
      [copy.row.created, rowTime(item.ts, now)],
      ...(until === undefined
        ? []
        : [[copy.row.window[action], rowTime(until * 1000, now)] as const]),
    ],
    cta: copy.action[action],
  }
}

const REFUSALS: readonly string[] = [
  "paylink.claimed",
  "paylink.windowClosed",
] satisfies TakeBackRefusal[]

/** Where the page's reply leaves the sheet. A refusal sends it back to the link, to read again. */
export function afterTakeBack(
  { action, label }: Extract<TakeBackStep, { name: "working" }>,
  reply: EngineReply<"recoverPaylink">,
): TakeBackStep {
  if (reply.ok) return { name: "detail", tried: { action, label, sent: true } }
  const { failure } = reply
  // The user closed the passkey sheet: nothing was sent, and nothing needs saying.
  if (failure.code === "aborted") return { name: "confirm" }
  if (!REFUSALS.includes(failure.code)) return { name: "confirm", failure }
  const words =
    failure.code === "paylink.claimed" ? copy.refused.claimed : copy.refused.windowClosed[action]
  return { name: "detail", tried: { action, label, sent: false }, refusal: { failure, words } }
}
