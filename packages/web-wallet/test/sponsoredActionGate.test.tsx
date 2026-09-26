/**
 * A send whose allowance is proven spent does not reach the passkey prompt: the confirm button is
 * disabled and the reason sits beside it. A request sends no transaction and is never gated.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { deriveAllowanceState, type AllowanceSnapshot } from "@obsidion/front-core"
import type { ClaimFpcAllowance } from "@obsidion/sdk"

const { allowance } = vi.hoisted(() => ({
  allowance: { snapshot: undefined as unknown, refresh: vi.fn() },
}))
vi.mock("../src/features/allowance/useSponsoredAllowance", () => ({
  useSponsoredAllowance: () => allowance,
}))
vi.mock("../src/features/operations/operations", () => ({ useBusyLabel: () => "Busy" }))
vi.mock("@obsidion/web-ds", () => ({
  ConfirmationSheetDetailRow: () => null,
  PrimaryGradientButton: ({
    title,
    isDisabled,
    onClick,
  }: {
    title: string
    isDisabled?: boolean
    onClick?: () => void
  }) => (
    <button type="button" disabled={isDisabled} onClick={onClick}>
      {title}
    </button>
  ),
}))

const { PayConfirmForm } = await import("../src/features/contacts/PayConfirmForm")

const snapshotOf = (read: ClaimFpcAllowance): AllowanceSnapshot => ({
  status: "ready",
  scope: "alice|sandbox",
  read: { fpcAddress: "0xf9c", railId: 1, allowance: read },
  state: deriveAllowanceState(read),
  observedAtMs: Date.now(),
  refreshing: false,
})

const ready = (over: Partial<ClaimFpcAllowance>): AllowanceSnapshot =>
  snapshotOf({
    source: "summary",
    subscribed: true,
    uses: 0,
    maxTx: 100,
    refillPeriod: 86_400,
    nextUses: 0,
    renewsAt: 53_600,
    spendable: false,
    available: 0,
    anchor: { blockNumber: 1, timestamp: 50_000 },
    ...over,
  } as ClaimFpcAllowance)

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  allowance.refresh.mockClear()
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

const render = (isSend: boolean) =>
  act(async () =>
    root.render(
      <PayConfirmForm
        title="Send"
        amount={5}
        note=""
        ready
        busy={false}
        overspent={false}
        isSend={isSend}
        onConfirm={() => {}}
      />,
    ),
  )

const confirm = () => container.querySelector("button")!
const reason = () => container.querySelector('[data-testid="sponsored-action-blocked"]')

describe("sponsored action gate on the send confirmation", () => {
  it("disables a send the allowance cannot pay for and says when it renews", async () => {
    allowance.snapshot = ready({})
    await render(true)
    expect(confirm().disabled).toBe(true)
    expect(reason()?.textContent).toMatch(
      /No sponsored transactions left\. Next allowance eligible in about 1 h\./,
    )
    expect(allowance.refresh).toHaveBeenCalled()
  })

  it("does not hold a send on a cached refusal while the new read is pending, and holds it again when the new read still refuses", async () => {
    allowance.snapshot = { ...(ready({}) as object), refreshing: true }
    await render(true)
    expect(confirm().disabled).toBe(false)
    expect(reason()).toBeNull()

    allowance.snapshot = ready({})
    await render(true)
    expect(confirm().disabled).toBe(true)
    expect(reason()?.textContent).toMatch(/^⚠ No sponsored transactions left\./)
  })

  it("lets a stored zero the send renews through", async () => {
    allowance.snapshot = ready({ spendable: true, available: 100 })
    await render(true)
    expect(confirm().disabled).toBe(false)
    expect(reason()).toBeNull()
  })

  it("does not block on a renewal an older ClaimFPC cannot report", async () => {
    allowance.snapshot = snapshotOf({
      source: "legacy",
      subscribed: true,
      uses: 0,
      maxTx: 100,
      refillPeriod: 86_400,
    })
    await render(true)
    expect(confirm().disabled).toBe(false)
  })

  it("never gates a request", async () => {
    allowance.snapshot = ready({})
    await render(false)
    expect(confirm().disabled).toBe(false)
    expect(reason()).toBeNull()
    expect(allowance.refresh).not.toHaveBeenCalled()
  })
})
