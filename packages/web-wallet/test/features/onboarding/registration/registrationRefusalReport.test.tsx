/**
 * Guards: a passkey refusal on a registration screen keeps the refused error as its card's cause,
 * so Report this issue carries the refusal and the attempt it ended.
 */
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
vi.setConfig({ testTimeout: 30_000 })

const h = vi.hoisted(() => ({ refusal: undefined as unknown }))

vi.mock("@obsidion/wallet-features/flows/identity/passkeyAccount", async (original) => ({
  ...(await original<object>()),
  reusePasskeyAccount: async () => {
    throw h.refusal
  },
}))

vi.mock("../../../../src/session/useL1Wallet", () => ({
  useL1Wallet: () => ({
    account: "0x00000000000000000000000000000000000000f1",
    walletName: "Test wallet",
    connect: async () => {},
  }),
}))

let container: HTMLDivElement
let root: Root

const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))

beforeEach(async () => {
  const { noPrf } = await import("@obsidion/passkey-web")
  h.refusal = noPrf()
  const { openTestSession } = await import("../../../support/session")
  openTestSession({ wallet: {} })
  const { pageRoot } = await import("../../../support/page")
  container = document.createElement("div")
  document.body.appendChild(container)
  root = pageRoot(container)
})

afterEach(async () => {
  act(() => root.unmount())
  container.remove()
  const { testErrors } = await import("../../../support/errors")
  while (testErrors().shown.get().length) testErrors().dismiss()
})

/** Clicks the card's Report this issue and returns the outcome its snapshot carries. */
async function reportedOutcome() {
  await act(async () =>
    container.querySelector<HTMLElement>('[data-testid="passkey-report"]')!.click(),
  )
  const { testErrors } = await import("../../../support/errors")
  return testErrors().shown.get()[0]?.diagnostics?.outcome
}

describe("a registration screen's passkey refusal report", () => {
  it("the manual sweep's card carries the refusal of the attempt it ended", async () => {
    const { ManualSweepAction } = await import(
      "../../../../src/ui/onboarding/RegistrationDepositDetailModal/RegistrationDepositDetailModal"
    )
    const { pendingRecord } = await import("../../../support/registrationFixtures")
    const { ScreeningProvider } = await import("@obsidion/front-core/react")
    const { testScreenings } = await import("../../../support/page")
    await act(async () =>
      root.render(
        <ScreeningProvider screenings={testScreenings()}>
          <ManualSweepAction record={pendingRecord()} attempt={{ current: undefined }} />
        </ScreeningProvider>,
      ),
    )
    await act(async () =>
      container.querySelector<HTMLElement>('[data-testid="manual-sweep"]')!.click(),
    )
    await flush()

    expect(await reportedOutcome()).toMatchObject({
      outcome: "refused",
      reason: "no_prf",
      refusal: { class: "passkey.noPrf" },
      sameError: true,
    })
  })

  it("the refund's card carries the refusal", async () => {
    const { RegistrationRefundAction } = await import(
      "../../../../src/ui/onboarding/RegistrationRefundAction/RegistrationRefundAction"
    )
    const { pendingRecord } = await import("../../../support/registrationFixtures")
    const copy = (
      await import(
        "@obsidion/wallet-features/onboarding/RegistrationRefundAction/RegistrationRefundAction.copy"
      )
    ).default
    await act(async () =>
      root.render(<RegistrationRefundAction record={pendingRecord()} onRestart={async () => {}} />),
    )
    const recover = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes(copy.recoverAction),
    )!
    await act(async () => recover.click())
    await flush()

    expect(await reportedOutcome()).toMatchObject({
      outcome: "refused",
      reason: "no_prf",
      refusal: { class: "passkey.noPrf" },
    })
  })
})
