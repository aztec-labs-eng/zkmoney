import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ContactAvatar, type ContactAvatarProps } from "../src/components/ContactAvatar"
import { MenuList, MenuListRow } from "../src/components/MenuList"
import { PaymentBubble } from "../src/components/PaymentBubble"
import { PrivacyRating, PrivacyRing } from "../src/components/PrivacyRating"

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const mount = (node: ReturnType<typeof createElement>) => {
  act(() => root.render(node))
  return host
}

describe("ContactAvatar", () => {
  it.each<[ContactAvatarProps, string]>([
    [{ kind: "friend", name: "@alex" }, "A"],
    [{ kind: "wallet", name: "Rainbow" }, ""],
    [{ kind: "logo", name: "ether.fi" }, ""],
  ])("draws %o with the initial %j", (props, text) => {
    expect(mount(createElement(ContactAvatar, props)).textContent).toBe(text)
  })

  it("shows a logo only for the logo kind", () => {
    const shown = mount(createElement(ContactAvatar, { kind: "logo", name: "x", src: "data:," }))
    expect(shown.querySelector("img")?.getAttribute("src")).toBe("data:,")
    const tile = mount(createElement(ContactAvatar, { kind: "wallet", name: "x", src: "data:," }))
    expect(tile.querySelector("img")).toBeNull()
    expect(tile.querySelector("svg")).not.toBeNull()
  })
})

describe("PrivacyRing", () => {
  it("draws one arc per question in its tone", () => {
    const ring = mount(createElement(PrivacyRing, { tones: ["direct", "weak", "clear"] }))
    const tones = [...ring.querySelectorAll("path")].map((p) => p.getAttribute("data-tone"))
    expect(tones).toEqual(["direct", "weak", "clear"])
  })
})

describe("PrivacyRating", () => {
  const tones = ["clear", "clear", "clear"] as const

  it("keeps the level as the name when only the ring shows", () => {
    const el = mount(createElement(PrivacyRating, { tones, label: "High", hideLabel: true }))
    expect(el.textContent).toBe("")
    expect(el.firstElementChild?.getAttribute("aria-label")).toBe("High")
  })

  it("is a button only with onClick", () => {
    const onClick = vi.fn()
    const el = mount(
      createElement(PrivacyRating, { tones, label: "High", variant: "pill", onClick }),
    )
    const button = el.querySelector("button")!
    act(() => button.click())
    expect(onClick).toHaveBeenCalledOnce()
    expect(
      mount(createElement(PrivacyRating, { tones, label: "High" })).querySelector("button"),
    ).toBeNull()
  })
})

describe("PaymentBubble", () => {
  it("keeps its actions out of the control that opens it", () => {
    const onOpen = vi.fn()
    const onPay = vi.fn()
    const el = mount(
      createElement(PaymentBubble, {
        side: "in",
        label: "@alex requested",
        amount: "$50.25",
        meta: "11:20 · Unpaid",
        onOpen,
        openLabel: "Request details",
        actions: [{ label: "Pay $50.25", onClick: onPay, primary: true }],
      }),
    )
    const pay = el.querySelector<HTMLButtonElement>("button")!
    act(() => pay.click())
    expect(onPay).toHaveBeenCalledOnce()
    expect(onOpen).not.toHaveBeenCalled()
    expect(el.querySelector("[role=button]")?.contains(pay)).toBe(false)
  })

  it("names a loading action while its spinner shows", () => {
    const el = mount(
      createElement(PaymentBubble, {
        side: "out",
        label: "You requested",
        amount: "$5.00",
        meta: "Unpaid",
        actions: [{ label: "Remind", onClick: () => {}, loading: true }],
      }),
    )
    const button = el.querySelector("button")!
    expect(button.disabled).toBe(true)
    expect(button.getAttribute("aria-label")).toBe("Remind")
  })
})

describe("MenuListRow", () => {
  it("runs a row's action alone, outside the button that opens the row", () => {
    const onOpen = vi.fn()
    const onExplain = vi.fn()
    const el = mount(
      createElement(
        MenuList,
        { ariaLabel: "Contacts" },
        createElement(MenuListRow, {
          title: "Ada",
          onClick: onOpen,
          action: createElement(PrivacyRating, {
            tones: ["clear", "clear", "clear"],
            label: "High",
            onClick: onExplain,
          }),
        }),
      ),
    )
    const [open, explain] = [...el.querySelectorAll<HTMLButtonElement>("button")]
    act(() => explain.click())
    expect(onExplain).toHaveBeenCalledOnce()
    expect(onOpen).not.toHaveBeenCalled()
    expect(open.contains(explain)).toBe(false)
    act(() => open.click())
    expect(onOpen).toHaveBeenCalledOnce()
  })
})
