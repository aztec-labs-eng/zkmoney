/** A browser that opened an account before leads with "Log in"; a first visit leads with "Open account". */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../src/features/onboarding/steps/LandingFeatureCards", () => ({
  LandingFeatureCards: () => null,
  useLandingRate: () => ({ ready: true, apy: 0.045 }),
}))

import { CreateWalletStep } from "../src/features/onboarding/steps/CreateWalletStep"

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function render(props: { returning?: boolean; busy?: boolean }) {
  const onCreate = vi.fn()
  const onLogIn = vi.fn()
  act(() =>
    root.render(
      <CreateWalletStep
        busy={props.busy ?? false}
        returning={props.returning}
        onCreate={onCreate}
        onLogIn={onLogIn}
        onCancel={() => {}}
      />,
    ),
  )
  const primary = host.querySelector<HTMLButtonElement>(".ww-landing__form > button")!
  const link = host.querySelector<HTMLButtonElement>(".ww-invite__footer button")
  return { onCreate, onLogIn, primary, link }
}

describe("CreateWalletStep", () => {
  it("leads with Open account on a first visit", () => {
    const { onCreate, onLogIn, primary, link } = render({})
    expect(primary.textContent).toContain("Open account")
    expect(link?.textContent).toBe("Log in")
    act(() => primary.click())
    act(() => link!.click())
    expect(onCreate).toHaveBeenCalledOnce()
    expect(onLogIn).toHaveBeenCalledOnce()
  })

  it("leads with Log in on a returning browser", () => {
    const { onCreate, onLogIn, primary, link } = render({ returning: true })
    expect(primary.textContent).toContain("Log in")
    expect(link?.textContent).toBe("Open account")
    act(() => primary.click())
    act(() => link!.click())
    expect(onLogIn).toHaveBeenCalledOnce()
    expect(onCreate).toHaveBeenCalledOnce()
  })

  it("shows the busy Open account button once a returning visitor opens one", () => {
    const { primary, link } = render({ returning: true, busy: true })
    expect(primary.textContent).toContain("Open account")
    expect(link).toBeNull()
  })
})
