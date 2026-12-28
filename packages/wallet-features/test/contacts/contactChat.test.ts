// @vitest-environment node
/** Who a chat is with, each item's bubble words, and the day labels between them. */
import { describe, expect, it } from "vitest"
import type { ChatItem, ChatRole } from "@obsidion/front-core/headless"
import {
  bubbleOf,
  chatContactOf,
  chatMessageOf,
  roleBubbleOf,
  roleBubbleTime,
  withDays,
  type ChatMessage,
} from "../../src/contacts/contactChat"
import { formatDateLabel, formatTimeLabel } from "../../src/dateLabels"
import { usdCents } from "../../src/money"
import { fmt } from "../../src/fmt"
import copy from "../../src/contacts/contactChat.copy"

const { label, meta } = copy
const message = (role: ChatRole, over: Partial<ChatMessage> = {}): ChatMessage => ({
  id: "m",
  dateLabel: "Today",
  time: "11:20",
  amount: "+$50.25",
  role,
  item: {} as ChatItem,
  ...over,
})
const time = "11:20"

describe("bubbleOf", () => {
  it("puts a friend's requests on their side and the user's on the right, unpaid until answered", () => {
    expect(bubbleOf(message("request-in"), "@alex", false)).toEqual({
      side: "in",
      label: fmt(label.requested, { name: "@alex" }),
      amount: "$50.25",
      meta: fmt(meta.unpaid, { time }),
      metaTone: "default",
      struck: false,
    })
    expect(bubbleOf(message("request-out"), "@alex", false)).toMatchObject({
      side: "out",
      label: label.youRequested,
      meta: fmt(meta.unpaid, { time }),
    })
    expect(bubbleOf(message("request-paid"), "@alex", false)).toMatchObject({
      side: "in",
      meta: fmt(meta.paid, { time }),
    })
  })

  it("strikes a declined request and a failed or cancelled payment in the error tone", () => {
    expect(bubbleOf(message("request-declined"), "@alex", false)).toMatchObject({
      meta: fmt(meta.declined, { time }),
      metaTone: "error",
      struck: true,
    })
    expect(bubbleOf(message("sent-failed", { status: "failed" }), "@alex", false)).toMatchObject({
      side: "out",
      meta: fmt(meta.failed, { time }),
      metaTone: "error",
      struck: true,
    })
    expect(
      bubbleOf(message("received-cancelled", { status: "cancelled" }), "@alex", false),
    ).toMatchObject({ side: "in", meta: fmt(meta.cancelled, { time }), struck: true })
  })

  it("says a request on its way is sending, and one that did not go out failed, with its amount kept", () => {
    expect(bubbleOf(message("request-out"), "@alex", false, "sending")).toMatchObject({
      meta: meta.sending,
      metaTone: "default",
    })
    expect(bubbleOf(message("request-out"), "@alex", false, "failed")).toMatchObject({
      meta: fmt(meta.failed, { time }),
      metaTone: "error",
      struck: false,
    })
  })

  it("says a payment on its way is sending, and a receive on its way pending", () => {
    expect(bubbleOf(message("sent-proving", { status: "proving" }), "@alex", false).meta).toBe(
      meta.sending,
    )
    expect(bubbleOf(message("sent-pending", { status: "pending" }), "@alex", false).meta).toBe(
      meta.sending,
    )
    expect(bubbleOf(message("received-pending", { status: "pending" }), "Rainbow", true).meta).toBe(
      meta.arriving,
    )
    expect(
      bubbleOf(message("sent-pending", { status: "needsRecovery" }), "Rainbow", true).meta,
    ).toBe(meta.needsRecovery)
  })

  it("names a friend's transfers by who sent them, unsigned", () => {
    expect(
      bubbleOf(message("sent-confirmed", { amount: "-$45.00" }), "@alex", false),
    ).toMatchObject({
      side: "out",
      label: label.youSent,
      amount: "$45.00",
      meta: time,
    })
    expect(bubbleOf(message("received-confirmed"), "@alex", false)).toMatchObject({
      side: "in",
      label: fmt(label.sentYou, { name: "@alex" }),
      amount: "$50.25",
    })
  })

  it("calls an address's transfers withdrawals and deposits, and keeps a deposit's plus", () => {
    expect(
      bubbleOf(message("sent-confirmed", { amount: "-$31.00" }), "Rainbow", true),
    ).toMatchObject({
      label: fmt(label.withdrawal, { name: "Rainbow" }),
      amount: "$31.00",
    })
    expect(
      bubbleOf(message("received-confirmed", { amount: "+$89.12" }), "Rainbow", true),
    ).toMatchObject({
      label: fmt(label.deposit, { name: "Rainbow" }),
      amount: "+$89.12",
    })
  })
})

const pill = copy.pill
const view = (role: ChatRole) => roleBubbleOf(role)
const plain = { error: false, struck: false, tick: "none", request: false, settled: false }

describe("roleBubbleOf", () => {
  it("shows open requests as gold request bubbles on the asker's side", () => {
    expect(view("request-out")).toEqual({
      ...plain,
      side: "right",
      label: pill.owesYou,
      icon: "clock",
      request: true,
    })
    expect(view("request-in")).toEqual({
      ...plain,
      side: "left",
      label: pill.youOwe,
      icon: "clock",
      request: true,
    })
  })

  it("says a request on its way is pending, and one that did not go out failed", () => {
    const asked = { ...plain, side: "right", request: true }
    expect(roleBubbleOf("request-out", "sending")).toEqual({
      ...asked,
      label: pill.pending,
      icon: "clock-outline",
    })
    expect(roleBubbleOf("request-out", "failed")).toEqual({
      ...asked,
      label: pill.failed,
      icon: "clock",
      error: true,
    })
  })

  it("shows a paid request as settled and a declined one struck in red", () => {
    expect(view("request-paid")).toEqual({
      ...plain,
      side: "left",
      label: pill.youPaid,
      icon: "check",
      settled: true,
    })
    expect(view("request-declined")).toEqual({
      ...plain,
      side: "left",
      label: pill.declined,
      icon: "reply-slash",
      error: true,
      struck: true,
    })
  })

  it("puts sends on the right and receives on the left, two ticks once mined", () => {
    expect(view("sent-confirmed")).toEqual({
      ...plain,
      side: "right",
      label: pill.sent,
      icon: "forward",
      tick: "mined",
    })
    expect(view("received-confirmed")).toEqual({
      ...plain,
      side: "left",
      label: pill.received,
      icon: "reply",
      tick: "mined",
    })
  })

  it("marks a transfer proving with a spinner and pending with one tick", () => {
    expect(view("sent-proving")).toEqual({
      ...plain,
      side: "right",
      label: pill.pending,
      icon: "clock-outline",
      tick: "proving",
    })
    expect(view("received-pending")).toEqual({
      ...plain,
      side: "left",
      label: pill.pending,
      icon: "clock-outline",
      tick: "sent",
    })
  })

  it("strikes a failed or cancelled transfer in red, labeled by which", () => {
    const struck = { ...plain, icon: "reply-slash", error: true, struck: true }
    expect(view("sent-failed")).toEqual({ ...struck, side: "right", label: pill.failed })
    expect(view("received-cancelled")).toEqual({ ...struck, side: "left", label: pill.cancelled })
  })

  it("shows a transfer's state in place of the time while it has one", () => {
    expect(roleBubbleTime(message("sent-pending", { status: "proving" }))).toBe(copy.state.proving)
    expect(roleBubbleTime(message("sent-confirmed"))).toBe(time)
  })
})

describe("withDays", () => {
  it("labels the first message of each day, once", () => {
    const [earlier, today] = ["27 November", "Today"]
    const a = message("sent-confirmed", { id: "a", dateLabel: earlier })
    const b = message("sent-confirmed", { id: "b", dateLabel: today })
    const c = message("received-confirmed", { id: "c", dateLabel: today })
    expect(withDays([a, b, c]).map((e) => (e.kind === "day" ? e.label : e.message.id))).toEqual([
      earlier,
      a.id,
      today,
      b.id,
      c.id,
    ])
  })

  it("gives every entry its own key", () => {
    const same = message("sent-confirmed", { id: "x" })
    const keys = withDays([same, same]).map((e) => e.key)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it("is empty for no messages", () => {
    expect(withDays([])).toEqual([])
  })
})

describe("chatContactOf", () => {
  const address = `0x${"ab".repeat(32)}`

  it("takes a payable contact's tag, address and retired addresses", () => {
    expect(
      chatContactOf({ name: "Alice", tag: "@alice", address, retiredAddresses: ["0xold"] }),
    ).toEqual({ tag: "@alice", address, retiredAddresses: ["0xold"], addressKind: "aztec-l2" })
  })

  it("names a pending handshake by its tag, else its name, with no address", () => {
    expect(chatContactOf({ name: "Bob", tag: "@bob", address: "" })).toEqual({
      tag: "@bob",
      addressKind: "aztec-l2",
    })
    expect(chatContactOf({ name: "Bob", address: "" })).toEqual({
      tag: "Bob",
      addressKind: "aztec-l2",
    })
  })
})

describe("chatMessageOf", () => {
  const ts = Date.UTC(2026, 1, 3, 11, 15)
  const money = { atomic: 2523n, decimals: 2 }
  const item = (over: Partial<ChatItem> = {}) =>
    ({ id: "i1", ts, role: "sent-confirmed", amount: { money, sign: "+" }, ...over } as ChatItem)

  it("dates the bubble, times it, and signs its dollars", () => {
    const one = item({ memo: "lunch" })
    expect(chatMessageOf(one, ts)).toEqual({
      id: "i1",
      dateLabel: formatDateLabel(ts, ts),
      time: formatTimeLabel(ts),
      amount: `+${usdCents(money)}`,
      role: "sent-confirmed",
      status: undefined,
      memo: "lunch",
      item: one,
    })
  })

  it("counts a bubble that moves an investing asset in the asset's units", () => {
    const half = { atomic: 5n * 10n ** 17n, decimals: 18 }
    const withdrawal = item({ amount: { money: half, sign: "-" } })

    expect(chatMessageOf(withdrawal, ts, "ETH").amount).toBe(`-${["0.5", "ETH"].join(" ")}`)
  })

  it("keeps a transfer's state, and reads an amount not known yet as detecting", () => {
    const read = chatMessageOf(item({ status: "needsRecovery", amount: "detecting" }), ts)
    expect(read.status).toBe("needsRecovery")
    expect(read.amount).toBe(copy.detecting)
  })
})
