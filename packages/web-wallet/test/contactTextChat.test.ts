import { describe, expect, it } from "vitest"
import type { ChatMessage } from "@obsidion/front-core"
import {
  dateLabelOf,
  mergeContactChat,
  textChatMessageOf,
  type TextChatMessage,
} from "../src/features/contacts/textChat"

const NOON = new Date(2026, 7, 27, 12, 0).getTime()

function payment(id: string, timestamp: number): ChatMessage {
  return {
    id,
    dateLabel: "Today",
    timeLabel: "12:00",
    amount: "-$1.00",
    role: "sent-confirmed",
    timestamp,
  }
}

function text(id: string, timestamp: number): TextChatMessage {
  return textChatMessageOf({ id, sentAtMs: timestamp, direction: "incoming", text: `hi ${id}` })
}

describe("textChatMessageOf", () => {
  it("maps the wire row onto a renderable bubble", () => {
    const item = textChatMessageOf({
      id: "m1",
      sentAtMs: NOON,
      direction: "outgoing",
      text: "hello",
    })
    expect(item).toEqual({
      kind: "text",
      id: "m1",
      timestamp: NOON,
      direction: "outgoing",
      text: "hello",
      dateLabel: "Today",
      timeLabel: "12:00",
    })
  })
})

describe("mergeContactChat", () => {
  it("interleaves payments and texts chronologically", () => {
    const merged = mergeContactChat(
      [payment("p1", NOON), payment("p2", NOON + 2000)],
      [text("t1", NOON + 1000), text("t2", NOON + 3000)],
    )
    expect(merged.map((m) => (m.kind === "text" ? m.id : m.message.id))).toEqual([
      "p1",
      "t1",
      "p2",
      "t2",
    ])
  })

  it("keeps a payment before a text at the same timestamp", () => {
    const merged = mergeContactChat([payment("p1", NOON)], [text("t1", NOON)])
    expect(merged.map((m) => m.kind)).toEqual(["payment", "text"])
  })

  it("exposes a uniform date label for section separators", () => {
    const merged = mergeContactChat([payment("p1", NOON)], [text("t1", NOON + 1000)])
    expect(merged.map(dateLabelOf)).toEqual(["Today", "Today"])
  })
})
