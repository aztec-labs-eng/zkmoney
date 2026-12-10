/**
 * The split bill's usage events on the requester's device. They leave only through
 * `telemetry.event`, which sends nothing unless the user agreed to share anonymous usage data.
 * No event carries a tag, a name, a note, an address, an exact amount or what names the split.
 */
import {
  amountBucket,
  PAY_APP_IDS,
  type PaymentRequest,
  type PayMethod,
  type PlatformTelemetry,
  type ShareState,
  type Split,
  type SplitPayer,
  type TelemetryProps,
} from "@obsidion/front-core/headless"
import { evenShare } from "./splitForm"

/** How a share was paid: from a zk.money balance, at a deposit address, or another way. */
export const SPLIT_PAID_VIA = ["zkmoney", "ethereum", "other_way"] as const
/** How a share names its payer. */
export const SPLIT_PAYERS = ["tag", "name", "open"] as const
/** The requester's way a share paid another way was paid with: its kind, or its app. */
export const SPLIT_PAY_WAYS: readonly string[] = ["bank", "crypto", "other", ...PAY_APP_IDS]

export interface SplitEvent {
  name: "split_created" | "split_share_paid" | "split_settled" | "split_cancelled"
  props: TelemetryProps
}

/** Sends `events`; the telemetry drops them unless the user shares usage data. */
export function sendSplitEvents(
  telemetry: Pick<PlatformTelemetry, "event">,
  events: readonly SplitEvent[],
): void {
  for (const { name, props } of events) telemetry.event(name, props)
}

const billOf = (split: Split): bigint =>
  split.shares.reduce((sum, share) => sum + share.amountAtomic, split.mineAtomic)

const payerOf = (payer: SplitPayer): (typeof SPLIT_PAYERS)[number] =>
  "tag" in payer ? "tag" : "name" in payer ? "name" : "open"

/** `split_created`: how many split it, the bill's range, and how the shares name their payers. */
export function splitCreated(split: Split): SplitEvent {
  const people = split.shares.length + 1
  const bill = billOf(split)
  const each = evenShare(bill, people, split.token.decimals)
  const count = (kind: (typeof SPLIT_PAYERS)[number]) =>
    split.shares.filter(({ payer }) => payerOf(payer) === kind).length
  return {
    name: "split_created",
    props: {
      people,
      amount_bucket: amountBucket(bill, split.token.decimals),
      even: split.shares.every((share) => share.amountAtomic === each),
      tagged_shares: count("tag"),
      named_shares: count("name"),
      open_shares: count("open"),
      pay_ways: split.payDetails?.methods.length ?? 0,
    },
  }
}

/** How a paid share was paid, from its state and its request, and the way its payer named. */
function paidHow(
  state: ShareState,
  request: PaymentRequest | undefined,
  methods: readonly PayMethod[],
): TelemetryProps {
  if (state === "paidOutside") {
    const way = methods.find((method) => method.id === request?.claimedPaid?.method)
    return {
      paid_via: "other_way",
      ...(way && { pay_way: way.kind === "app" ? way.app : way.kind }),
    }
  }
  return { paid_via: request?.paidByDeposit ? "ethereum" : "zkmoney" }
}

/**
 * The events split `index` gives as `next`, the version this device saves, against `before`, the
 * versions it held: each share owed in all of them and paid in `next`, then every share paid or the
 * cancel. A change any earlier version holds was reported by the device that saved it.
 */
export function splitChanged(
  before: readonly Split[],
  next: Split,
  index: number,
  requests: readonly PaymentRequest[],
  methods: readonly PayMethod[],
): SplitEvent[] {
  const owedBefore = (share: number) => before.every((s) => s.shares[share]?.state === "owed")
  const events: SplitEvent[] = next.shares.flatMap((share, i): SplitEvent[] => {
    if (share.state === "owed" || !owedBefore(i)) return []
    const request = requests.find((r) => r.split?.index === index && r.split.share === i)
    return [
      {
        name: "split_share_paid",
        props: {
          ...paidHow(share.state, request, methods),
          payer: payerOf(share.payer),
          amount_bucket: amountBucket(share.amountAtomic, next.token.decimals),
        },
      },
    ]
  })
  const owed = next.shares.filter((share) => share.state === "owed").length
  const settledBefore = before.some((s) => s.cancelled || s.shares.every((x) => x.state !== "owed"))
  if (next.cancelled && !before.some((s) => s.cancelled))
    events.push({
      name: "split_cancelled",
      props: { paid_shares: next.shares.length - owed, owed_shares: owed },
    })
  else if (!next.cancelled && owed === 0 && !settledBefore)
    events.push({
      name: "split_settled",
      props: {
        people: next.shares.length + 1,
        amount_bucket: amountBucket(billOf(next), next.token.decimals),
      },
    })
  return events
}
