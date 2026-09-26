import { act, useEffect } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes, useNavigate, useOutletContext } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const loadWalletIdentity = vi.fn()
vi.mock("../src/features/identity/walletIdentity", () => ({ loadWalletIdentity }))
const useSponsoredRailPending = vi.fn()
vi.mock("../src/features/onboarding/sponsoredRailReadiness", () => ({ useSponsoredRailPending }))
let pageMounts = 0
vi.mock("../src/features/contacts/ContactDetailScreen", () => ({
  ContactDetailScreen: function Page() {
    const navigate = useNavigate()
    useEffect(() => {
      pageMounts += 1
    }, [])
    return (
      <button type="button" onClick={() => navigate("send", { state: { from: "detail" } })}>
        contact page
      </button>
    )
  },
}))
vi.mock("../src/features/contacts/SendScreen", () => ({ SendScreen: () => <div>send screen</div> }))

const { ContactRoute } = await import("../src/App")

function PayModal() {
  const { railReady } = useOutletContext<{ railReady: boolean }>()
  return <div>{railReady ? "pay modal ready" : "pay modal waiting"}</div>
}

describe("contact page with Send open over it", () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    pageMounts = 0
    loadWalletIdentity.mockReturnValue({ address: "0xabc", handle: "me" })
    useSponsoredRailPending.mockReturnValue(false)
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  const mount = (path: string) =>
    act(() => {
      root.render(
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="contacts/:idOrTag" element={<ContactRoute />}>
              <Route path="send" element={<PayModal />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      )
    })
  const openSend = () => act(() => host.querySelector("button")!.click())

  it("keeps the page mounted when Send opens", () => {
    mount("/contacts/bob")
    openSend()
    expect(host.textContent).toContain("contact page")
    expect(host.textContent).toContain("pay modal ready")
    expect(pageMounts).toBe(1)
  })

  it("opens the modal at once, not ready, while the name check has not answered", () => {
    useSponsoredRailPending.mockReturnValue(undefined)
    mount("/contacts/bob")
    openSend()
    expect(host.textContent).toContain("contact page")
    expect(host.textContent).toContain("pay modal waiting")
    expect(host.textContent).not.toContain("Loading zk.money")
  })

  it("shows the registration hold in place of the page", () => {
    useSponsoredRailPending.mockReturnValue(true)
    mount("/contacts/bob")
    openSend()
    expect(host.querySelector('[data-testid="registration-pending"]')).toBeTruthy()
    expect(host.textContent).not.toContain("contact page")
  })

  it("shows a still-registering account the page until Send opens", () => {
    useSponsoredRailPending.mockReturnValue(true)
    mount("/contacts/bob")
    expect(host.textContent).toContain("contact page")
    expect(host.querySelector('[data-testid="registration-pending"]')).toBeNull()
  })

  it("opens over the Send screen when not opened from the page", () => {
    mount("/contacts/bob/send")
    expect(host.textContent).toContain("send screen")
    expect(host.textContent).toContain("pay modal")
    expect(pageMounts).toBe(0)
  })
})
