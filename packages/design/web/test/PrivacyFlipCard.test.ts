import { act, createElement } from "react"
import type { Root } from "react-dom/client"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { PrivacyFlipCard } from "../src/components/PrivacyFlipCard"

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  act(() =>
    root.render(
      createElement(PrivacyFlipCard, {
        amount: "$155",
        cents: ".00",
        mineLabel: "mine",
        publicLabel: "public",
      }),
    ),
  )
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const card = () => host.firstElementChild as HTMLElement
const pressed = () =>
  Array.from(host.querySelectorAll("button"))
    .filter((b) => b.getAttribute("aria-pressed") === "true")
    .map((b) => b.textContent)
const tick = () =>
  act(() => void card().dispatchEvent(new Event("animationiteration", { bubbles: true })))
const click = (label: string) =>
  act(() =>
    Array.from(host.querySelectorAll("button"))
      .find((b) => b.textContent === label)!
      .click(),
  )

describe("PrivacyFlipCard", () => {
  it("opens on the owner's view and flips at each beat of its animation", () => {
    expect(pressed()).toEqual(["mine"])
    expect(card().dataset.view).toBe("mine")
    tick()
    expect(pressed()).toEqual(["public"])
    expect(card().dataset.view).toBe("public")
    tick()
    expect(pressed()).toEqual(["mine"])
  })

  it("ignores a beat from an animation inside it", () => {
    act(
      () =>
        void host
          .querySelector("button")!
          .dispatchEvent(new Event("animationiteration", { bubbles: true })),
    )
    expect(pressed()).toEqual(["mine"])
  })

  it("holds the view someone picks, beat or no beat", () => {
    click("public")
    expect(pressed()).toEqual(["public"])
    tick()
    tick()
    expect(pressed()).toEqual(["public"])
    click("mine")
    tick()
    expect(card().dataset.view).toBe("mine")
  })
})
