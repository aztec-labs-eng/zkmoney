/**
 * The way back to the default endpoints before sign-in: Settings is behind sign-in, and sign-in
 * reads L1 through a saved RPC, so the invitation frame offers the editor whenever one is saved.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

type Source = "default" | "settings" | "desktop"
const h = vi.hoisted(() => ({
  sources: { node: "default", l1Rpc: "default", enclave: "default" } as Record<string, string>,
}))

vi.mock("../src/config/env", () => ({
  getConfig: () => ({
    endpoints: Object.fromEntries(
      Object.entries(h.sources).map(([kind, source]) => [
        kind,
        { source, isDefault: source === "default" },
      ]),
    ),
  }),
}))
vi.mock("../src/ui/EndpointsModal", async (original) => ({
  ...(await original<typeof import("../src/ui/EndpointsModal")>()),
  EndpointsModal: ({ onClose }: { onClose: () => void }) => (
    <div data-testid="endpoints-modal">
      <button onClick={onClose}>close</button>
    </div>
  ),
}))
vi.mock("../src/ui/BrandLockup", () => ({ BrandLockup: () => null }))

const { InvitationChrome } = await import("../src/features/onboarding/InvitationChrome")

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  h.sources = { node: "default", l1Rpc: "default", enclave: "default" }
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

const mount = () => act(async () => root.render(<InvitationChrome>content</InvitationChrome>))
const pill = () => container.querySelector<HTMLButtonElement>('[data-testid="invite-endpoints"]')

describe("InvitationChrome endpoints pill", () => {
  it("shows nothing while every endpoint is the default", async () => {
    await mount()
    expect(pill()).toBeNull()
  })

  it("names the saved endpoints and opens the editor", async () => {
    h.sources.l1Rpc = "settings"
    await mount()
    expect(pill()!.textContent).toBe("CUSTOM RPC")
    await act(async () => pill()!.click())
    expect(container.querySelector('[data-testid="endpoints-modal"]')).not.toBeNull()
  })

  it.each(["desktop"] as Source[])("leaves %s endpoints to the launcher's page", async (source) => {
    h.sources.node = source
    await mount()
    expect(pill()).toBeNull()
  })
})
