import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const loadWalletIdentity = vi.fn()
vi.mock("../src/features/identity/walletIdentity", () => ({ loadWalletIdentity }))

const { NameGate } = await import("../src/App")

/**
 * Sponsored rails bill through ClaimFPC, whose eligibility witness is the NameClaim. A nameless
 * account has none, so the attempt is stopped here with the reason rather than at the fee.
 */
describe("name gate on the sponsored routes", () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    loadWalletIdentity.mockReset()
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  const mount = () =>
    act(() => {
      root.render(
        <MemoryRouter initialEntries={["/send"]}>
          <Routes>
            <Route element={<NameGate />}>
              <Route path="send" element={<div>send screen</div>} />
            </Route>
          </Routes>
        </MemoryRouter>,
      )
    })

  it("blocks the attempt, and says why, when the account has no name", () => {
    loadWalletIdentity.mockReturnValue({ address: "0xabc" })
    mount()
    expect(host.querySelector('[data-testid="name-required"]')).toBeTruthy()
    expect(host.textContent).toContain("Register a name first")
    expect(host.textContent).not.toContain("send screen")
  })

  it("lets a named account through", () => {
    loadWalletIdentity.mockReturnValue({ address: "0xabc", handle: "taga" })
    mount()
    expect(host.textContent).toContain("send screen")
    expect(host.querySelector('[data-testid="name-required"]')).toBeNull()
  })

  it("does not block before an identity exists — WalletGate owns that case", () => {
    loadWalletIdentity.mockReturnValue(null)
    mount()
    expect(host.textContent).toContain("send screen")
  })
})
