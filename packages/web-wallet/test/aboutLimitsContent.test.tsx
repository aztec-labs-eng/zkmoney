import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { AboutLimitsFacts } from "../src/features/limits/aboutLimitsView"
import { LIMITS_DOCS_URL } from "../src/lib/links"
import * as copy from "../src/features/limits/limitsCopy"

vi.mock("@obsidion/web-ds", () => ({
  Icon: ({ name }: { name: string }) => <svg data-icon={name} />,
}))

const { AboutLimitsContent } = await import("../src/features/limits/AboutLimitsContent")

const facts = (overrides: Partial<AboutLimitsFacts> = {}): AboutLimitsFacts => ({
  product: {
    deposit: { maximumUsd: "2500" },
    withdrawal: { maximumUsd: "2500" },
    send: { maximumUsd: "2500" },
  },
  sponsorship: { state: "renewal-unknown", maxTx: 100, refillPeriodSeconds: 86_400 },
  ...overrides,
})

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

const render = (props: React.ComponentProps<typeof AboutLimitsContent>) =>
  act(async () => root.render(<AboutLimitsContent {...props} />))

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)

describe("AboutLimitsContent", () => {
  it("renders each control as a named region with a machine-readable state", async () => {
    await render({ facts: facts() })
    const regions = [...container.querySelectorAll("section")].map((section) => ({
      name: document.getElementById(section.getAttribute("aria-labelledby")!)?.textContent,
      testId: section.dataset.testid,
      state: section.dataset.state,
    }))
    expect(regions).toEqual([
      { name: copy.LIMIT_TITLE, testId: "about-limits-operation", state: "known" },
      {
        name: copy.SPONSORSHIP_TITLE,
        testId: "about-limits-sponsorship",
        state: "renewal-unknown",
      },
    ])
    expect(byTestId("about-limits-sponsorship-state")?.textContent).toBe(
      copy.SPONSORSHIP_STATUS.renewalUnknown,
    )
  })

  it("pairs the state label with an icon hidden from assistive technology", async () => {
    await render({ facts: facts({ sponsorship: { state: "spent" } }) })
    const status = byTestId("about-limits-sponsorship-state")!
    expect(status.getAttribute("role")).toBe("status")
    expect(status.querySelector('[aria-hidden="true"] svg[data-icon]')).not.toBeNull()
  })

  it("presents rows as a description list", async () => {
    await render({ facts: facts() })
    const rows = [...byTestId("about-limits-operation")!.querySelectorAll("dl > div")].map(
      (row) => [row.querySelector("dt")?.textContent, row.querySelector("dd")?.textContent],
    )
    expect(rows).toEqual([
      [copy.LIMIT_ROW.send, "$2,500"],
      [copy.LIMIT_ROW.deposit, "$2,500"],
      [copy.LIMIT_ROW.withdrawal, "$2,500"],
    ])
  })

  it("ends with a link to the limits docs", async () => {
    await render({ facts: facts() })
    const link = byTestId("about-limits-more") as HTMLAnchorElement
    expect(link.href).toBe(LIMITS_DOCS_URL)
    expect(link.target).toBe("_blank")
    expect(link.textContent).toBe(copy.MORE_INFO)
    expect(container.firstElementChild!.lastElementChild).toBe(link)
  })

  it("offers Check again for a failed allowance read and keeps focus when it succeeds", async () => {
    const retry = vi.fn()
    await render({
      facts: facts({ sponsorship: { state: "unavailable" } }),
      onRetrySponsorship: retry,
    })
    const button = byTestId("about-limits-sponsorship-retry") as HTMLButtonElement
    expect(button.type).toBe("button")
    expect(button.textContent).toBe(copy.CHECK_AGAIN)
    button.focus()
    await act(async () => button.click())
    expect(retry).toHaveBeenCalledTimes(1)
    await render({
      facts: facts({ sponsorship: { state: "available", uses: 4, renews: true } }),
      onRetrySponsorship: retry,
    })
    expect(byTestId("about-limits-sponsorship-retry")).toBeNull()
    expect(document.activeElement).toBe(byTestId("about-limits-sponsorship-state"))
    expect(byTestId("about-limits-sponsorship-state")?.tabIndex).toBe(-1)
  })

  it("does not take focus back after the user moved it elsewhere", async () => {
    const elsewhere = document.createElement("button")
    document.body.appendChild(elsewhere)
    await render({
      facts: facts({ sponsorship: { state: "unavailable" } }),
      onRetrySponsorship: vi.fn(),
    })
    const button = byTestId("about-limits-sponsorship-retry")!
    button.focus()
    await act(async () => button.click())
    elsewhere.focus()
    await render({
      facts: facts({ sponsorship: { state: "available", uses: 4, renews: true } }),
      onRetrySponsorship: vi.fn(),
    })
    expect(document.activeElement).toBe(elsewhere)
    elsewhere.remove()
  })
})

describe("AboutLimitsContent topics", () => {
  const toggle = (id: string) => byTestId(`${id}-toggle`)!
  const body = (id: string) =>
    document.getElementById(toggle(id).getAttribute("aria-controls")!) as HTMLElement

  it("expands every section when no topic is given", async () => {
    await render({ facts: facts() })
    for (const id of ["about-limits-operation", "about-limits-sponsorship"]) {
      expect(toggle(id).getAttribute("aria-expanded")).toBe("true")
      expect(body(id).hidden).toBe(false)
    }
  })

  it("puts the requested topic first and expanded, and the others collapsed", async () => {
    await render({ facts: facts(), topic: "sponsorship" })
    const order = [...container.querySelectorAll("section")].map(
      (section) => section.dataset.testid,
    )
    expect(order).toEqual(["about-limits-sponsorship", "about-limits-operation"])
    expect(toggle("about-limits-sponsorship").getAttribute("aria-expanded")).toBe("true")
    expect(body("about-limits-sponsorship").hidden).toBe(false)
    expect(toggle("about-limits-operation").getAttribute("aria-expanded")).toBe("false")
    expect(body("about-limits-operation").hidden).toBe(true)
  })

  it("keeps a collapsed section's state and retry visible, and opens it on activation", async () => {
    const retry = vi.fn()
    await render({
      facts: facts({ sponsorship: { state: "unavailable" } }),
      topic: "limit",
      onRetrySponsorship: retry,
    })
    expect(body("about-limits-sponsorship").hidden).toBe(true)
    expect(byTestId("about-limits-sponsorship-state")?.textContent).toContain(
      copy.SPONSORSHIP_STATUS.unavailable,
    )
    await act(async () => byTestId("about-limits-sponsorship-retry")!.click())
    expect(retry).toHaveBeenCalledTimes(1)

    await act(async () => toggle("about-limits-sponsorship").click())
    expect(toggle("about-limits-sponsorship").getAttribute("aria-expanded")).toBe("true")
    expect(body("about-limits-sponsorship").hidden).toBe(false)
    await act(async () => toggle("about-limits-sponsorship").click())
    expect(body("about-limits-sponsorship").hidden).toBe(true)
  })

  it("shows the calling surface's lines first in their own section", async () => {
    await render({
      facts: facts(),
      details: { limit: <p data-testid="own-limit-line">At most 2,500 DAI here.</p> },
    })
    expect(body("about-limits-operation").firstElementChild).toBe(byTestId("own-limit-line"))
    expect(body("about-limits-sponsorship").contains(byTestId("own-limit-line"))).toBe(false)
  })
})
