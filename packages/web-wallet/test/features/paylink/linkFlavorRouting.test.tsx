/** `/link#<fragment>` serves three surfaces off one route. The fragment's pinned flavor picks the
 *  screen: a pot gets its own, an ordinary paylink gets the visitor page, and a fragment that does
 *  not decode gets the malformed card. */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const decoded: { link: { flavor: string; amount: string; status: string; url: string } | null } = {
  link: { flavor: "direct", amount: "12.50", status: "unclaimed", url: "https://w/link#frag" },
}

vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAztecContext: () => ({ obsidionWallet: undefined, rollupAddress: undefined }),
  useContractServiceContext: () => ({ contractService: undefined }),
}))
vi.mock("@obsidion/web-ds", () => ({
  Card: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  ScreenNavBar: ({ title }: { title: string }) => <h1>{title}</h1>,
  Spinner: () => null,
}))
vi.mock("../../../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../../../src/features/identity/walletIdentity", () => ({ loadOnboardedIdentity: () => null }))
vi.mock("../../../src/ui/OnboardingLayout", () => ({
  OnboardingLayout: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}))
vi.mock("../../../src/features/paylink/linkRecords", () => ({ rememberLink: vi.fn() }))
vi.mock("../../../src/features/paylink/claimStash", () => ({ stashClaimLink: vi.fn() }))
vi.mock("../../../src/features/paylink/PaylinkVisitorScreen", () => ({
  PaylinkVisitorScreen: () => <div>visitor screen</div>,
}))
vi.mock("../../../src/features/paylink/SplitLinkScreen", () => ({
  SplitLinkScreen: ({ fragment }: { fragment: string }) => <div>pot screen {fragment}</div>,
}))
vi.mock("../../../src/features/paylink/sponsoredPaylink", () => ({
  EmailPaylinkUnsupportedError: class EmailPaylinkUnsupportedError extends Error {},
  decodeLink: () => {
    if (!decoded.link) throw new Error("malformed")
    return decoded.link
  },
  emitLinkOpened: vi.fn(),
  viewLink: vi.fn(async () => decoded.link),
}))
vi.mock("../../../src/features/paylink/linkStatus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/features/paylink/linkStatus")>()),
  seededLink: () => {
    if (!decoded.link) throw new Error("malformed")
    return decoded.link
  },
}))

const { LinkViewScreen } = await import("../../../src/features/paylink/LinkViewScreen")

describe("LinkViewScreen flavor routing", () => {
  let container: HTMLDivElement
  let root: Root

  const render = async (fragment: string) => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[`/link#${fragment}`]}>
          <LinkViewScreen />
        </MemoryRouter>,
      )
    })
  }

  beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    decoded.link = { flavor: "direct", amount: "12.50", status: "unclaimed", url: "https://w/link#frag" }
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("routes a split fragment to the pot screen", async () => {
    decoded.link = { ...decoded.link!, flavor: "split" }
    await render("potfrag")
    expect(container.textContent).toContain("pot screen potfrag")
  })

  it("leaves an ordinary paylink on the visitor page", async () => {
    await render("directfrag")
    expect(container.textContent).toContain("visitor screen")
    expect(container.textContent).not.toContain("pot screen")
  })

  it("shows the malformed card for a fragment that does not decode", async () => {
    decoded.link = null
    await render("junk")
    expect(container.textContent).toContain("Payment link")
    expect(container.textContent).not.toContain("pot screen")
  })
})
