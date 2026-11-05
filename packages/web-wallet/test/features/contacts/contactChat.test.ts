// @vitest-environment node
/** Each chat role's bubble: its side, label, icon, tint and delivery mark. */
import { describe, expect, it } from "vitest"
import type { ChatRole } from "@obsidion/front-core"
import { bubbleViewOf } from "../../../src/features/contacts/contactChat"
import copy from "../../../src/features/contacts/contactChat.copy"

const { label } = copy
const view = (role: ChatRole) => bubbleViewOf(role)
const plain = { error: false, struck: false, tick: "none", request: false, settled: false }

describe("bubbleViewOf", () => {
  it("shows open requests as gold request bubbles on the asker's side", () => {
    expect(view("request-out")).toEqual({
      ...plain,
      side: "right",
      label: label.owesYou,
      icon: "clock",
      request: true,
    })
    expect(view("request-in")).toEqual({
      ...plain,
      side: "left",
      label: label.youOwe,
      icon: "clock",
      request: true,
    })
  })

  it("shows a paid request as settled and a declined one struck in red", () => {
    expect(view("request-paid")).toEqual({
      ...plain,
      side: "left",
      label: label.youPaid,
      icon: "check",
      settled: true,
    })
    expect(view("request-declined")).toEqual({
      ...plain,
      side: "left",
      label: label.declined,
      icon: "reply-slash",
      error: true,
      struck: true,
    })
  })

  it("puts sends on the right and receives on the left, two ticks once mined", () => {
    expect(view("sent-confirmed")).toEqual({
      ...plain,
      side: "right",
      label: label.sent,
      icon: "forward",
      tick: "mined",
    })
    expect(view("received-confirmed")).toEqual({
      ...plain,
      side: "left",
      label: label.received,
      icon: "reply",
      tick: "mined",
    })
  })

  it("marks a transfer proving with a spinner and pending with one tick", () => {
    expect(view("sent-proving")).toEqual({
      ...plain,
      side: "right",
      label: label.pending,
      icon: "clock-outline",
      tick: "proving",
    })
    expect(view("received-pending")).toEqual({
      ...plain,
      side: "left",
      label: label.pending,
      icon: "clock-outline",
      tick: "sent",
    })
  })

  it("strikes a failed or cancelled transfer in red, labeled by which", () => {
    const struck = { ...plain, icon: "reply-slash", error: true, struck: true }
    expect(view("sent-failed")).toEqual({ ...struck, side: "right", label: label.failed })
    expect(view("received-cancelled")).toEqual({ ...struck, side: "left", label: label.cancelled })
  })
})
