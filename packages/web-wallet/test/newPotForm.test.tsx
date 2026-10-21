/** The one new-pot form: where the pot lives, an optional goal and date, the refund setting only
 *  for a goal with a date, and savings shown as coming soon where the profile has none. */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const savingsToken = vi.hoisted(() => ({ value: "0x01" as string | undefined }))
const savingsCheck = vi.hoisted(() => ({ wait: undefined as Promise<void> | undefined }))

// No Sky deployment, or a frozen sUSDS portal, reads as no choice: the pot holds DAI.
vi.mock("../src/features/paylink/potSavingsSync", () => ({
  potSavingsChoice: async () => {
    await savingsCheck.wait
    return savingsToken.value ? { token: savingsToken.value, arrivalPortal: "0x5a" } : undefined
  },
}))
vi.mock("../src/features/savings/savingsGateway", () => ({
  useLiveSavingsApy: () => ({ settled: true, apy: 0.045 }),
}))
vi.mock("@obsidion/web-ds", () => {
  type P = Record<string, unknown>
  return {
    RowChevron: () => null,
    ComingSoonPill: () => <span>Coming soon</span>,
    PrimaryGradientButton: ({ title, onClick, isDisabled }: P) => (
      <button aria-label={title as string} disabled={!!isDisabled} onClick={onClick as () => void}>
        {title as string}
      </button>
    ),
    SettingsRow: ({ label, trailing, onClick, disabled }: P) => (
      <button aria-label={label as string} disabled={!!disabled} onClick={onClick as () => void}>
        {label as string}
        {trailing as React.ReactNode}
      </button>
    ),
    TextField: ({ label, placeholder, value, onChange, disabled }: P) => (
      <input
        aria-label={(label ?? placeholder) as string}
        placeholder={placeholder as string}
        disabled={!!disabled}
        value={value as string}
        onChange={(e) => (onChange as (v: string) => void)(e.target.value)}
      />
    ),
  }
})

const { NewPotForm } = await import("../src/features/paylink/NewPotForm")

let container: HTMLDivElement
let root: Root
const onSubmit = vi.fn()

async function render(groupName?: string) {
  await act(async () => {
    root.render(
      <NewPotForm
        groupName={groupName}
        memberCount={4}
        decimals={6}
        who="All 4 members"
        onSubmit={onSubmit}
      />,
    )
  })
  await act(async () => {})
}

const control = (label: string) =>
  container.querySelector<HTMLButtonElement | HTMLInputElement>(`[aria-label="${label}"]`)
/** A settings line, found by the label it starts with. */
const line = (label: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent?.startsWith(label))
const option = (text: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent === text)

async function click(el: Element | null | undefined) {
  if (!el) throw new Error("no such control")
  await act(async () => (el as HTMLElement).click())
}

async function type(label: string, value: string) {
  const input = control(label) as HTMLInputElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  savingsToken.value = "0x01"
  savingsCheck.wait = undefined
  onSubmit.mockClear()
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

describe("NewPotForm", () => {
  it("names where the pot lives and what starts it", async () => {
    await render()
    expect(container.textContent).toContain("On its own, not in a group")
    expect(control("Create pot")).not.toBeNull()
    await act(async () => root.unmount())
    root = createRoot(container)
    await render("Lisbon trip")
    expect(container.textContent).toContain("In Lisbon trip")
    expect(control("Start the pot")).not.toBeNull()
  })

  it("defaults to 2 of n, savings on, and decide then once there is a goal", async () => {
    await render()
    expect(container.textContent).toContain("2 of 4")
    expect(container.textContent).toContain("On · 4.5% a year")
    expect(line("If the goal is missed")).toBeUndefined()
    await type("Goal", "2000")
    expect(container.textContent).toContain("Decide then")
  })

  it("reads an empty goal as no goal", async () => {
    await render()
    expect((control("Goal") as HTMLInputElement).placeholder).toBe("No goal")
    await click(control("Create pot"))
    expect(onSubmit.mock.calls[0]![1].goal).toBeUndefined()
  })

  it("shows the goal as dollars once the field is left", async () => {
    await render()
    await type("Goal", "2000")
    const goal = control("Goal") as HTMLInputElement
    await act(async () => goal.blur())
    expect(goal.value).toBe("$2,000")
  })

  it("refunds a missed goal only with a date, and commits to it", async () => {
    await render()
    await type("What it's for", "Flights")
    await type("Goal", "2000")
    await click(line("If the goal is missed"))
    expect(option("Refund everyone")!.disabled).toBe(true)

    await type("Date", "2099-12-01")
    expect(container.textContent).toContain("By 1 Dec")
    await click(option("Refund everyone"))
    await click(control("Create pot"))

    const [name, settings] = onSubmit.mock.calls[0]!
    expect(name).toBe("Flights")
    expect(settings).toMatchObject({
      mode: "multisig",
      threshold: 2,
      goal: 2_000_000_000n,
      refundIfMissed: true,
      savings: true,
    })
    expect(settings.date).toBeGreaterThan(Date.now() / 1000)
  })

  it("shows savings as coming soon where the profile has none or its portal is frozen", async () => {
    savingsToken.value = undefined
    await render()
    expect(container.textContent).toContain("Coming soon")
    await click(control("Create pot"))
    expect(onSubmit.mock.calls[0]![1].savings).toBe(false)
  })

  it("waits for the savings check before it can start a pot", async () => {
    let settle!: () => void
    savingsCheck.wait = new Promise((resolve) => (settle = resolve))
    await render()
    expect(control("Create pot")!.disabled).toBe(true)
    await act(async () => settle())
    expect(control("Create pot")!.disabled).toBe(false)
    await click(control("Create pot"))
    expect(onSubmit.mock.calls[0]![1].savings).toBe(true)
  })

  it("opens a saving pot to anyone with the link, never a DAI pot", async () => {
    await render()
    expect(line("Anyone with the link")!.textContent).toContain("Can't add")
    await click(line("Anyone with the link"))
    await click(option("Can add"))
    expect(container.textContent).toContain("Anyone with the link sees the total")
    await click(control("Create pot"))
    expect(onSubmit.mock.calls[0]![1]).toMatchObject({ savings: true, anyoneCanAdd: true })

    await click(line("Savings"))
    await click(option("Off"))
    expect(line("Anyone with the link")).toBeUndefined()
    await click(control("Create pot"))
    expect(onSubmit.mock.calls[1]![1]).toMatchObject({ savings: false, anyoneCanAdd: false })
  })

  it("lets the creator alone decide", async () => {
    await render()
    await click(line("Moving money needs"))
    await click(option("Just me"))
    await click(control("Create pot"))
    expect(onSubmit.mock.calls[0]![1]).toMatchObject({ mode: "creator-only", threshold: 1 })
  })
})
