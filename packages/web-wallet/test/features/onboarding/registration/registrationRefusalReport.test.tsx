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

/** An auth with nothing cached whose every passkey prompt ends in `refusal`. */
const refusingAuth = (refusal: Error) => ({
  rpId: "localhost",
  recoverFromCache: async () => undefined,
  beginRecovery: async () => {
    throw refusal
  },
  adoptAccountPasskey: async () => {
    throw refusal
  },
})

const ACCOUNT = "0x00000000000000000000000000000000000000f1"

let container: HTMLDivElement
let root: Root

const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))

beforeEach(async () => {
  const { noPrf } = await import("@obsidion/passkey-web")
  const { openTestSession } = await import("../../../support/session")
  const { fakeL1Wallet, withL1Wallet } = await import("../../../support/fakeL1Wallet")
  const session = openTestSession({ wallet: {}, auth: refusingAuth(noPrf()) })
  withL1Wallet(
    session,
    fakeL1Wallet({ account: ACCOUNT, accounts: [ACCOUNT], walletName: "Test wallet" }).wallet,
  )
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

/** Taps Continue on the sign-in sheet, so the passkey is asked. */
async function continueSignIn() {
  await act(async () =>
    container.querySelector<HTMLElement>('[data-testid="sign-in-continue"]')!.click(),
  )
  await flush()
}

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
    await continueSignIn()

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
    await continueSignIn()

    expect(await reportedOutcome()).toMatchObject({
      outcome: "refused",
      reason: "no_prf",
      refusal: { class: "passkey.noPrf" },
    })
  })
})
