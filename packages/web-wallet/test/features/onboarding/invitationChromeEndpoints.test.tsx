/** Guards: the endpoints pill waits out a PXE boot and every screen that holds it. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { memoryStore, type Store } from "@obsidion/front-core"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { EndpointsHold } from "../../../src/ui/onboarding/EndpointsHold/EndpointsHold"

const h = vi.hoisted(() => ({ bootStatus: "ready" as "booting" | "ready" | "error" }))

vi.mock("../../../src/config/env", () => ({
  getConfig: () => ({
    endpoints: Object.fromEntries(
      ["node", "l1Rpc", "enclave"].map((kind) => [kind, { source: "default", isDefault: true }]),
    ),
  }),
}))
vi.mock("../../../src/ui/parts/BrandLockup", () => ({ BrandLockup: () => null }))
vi.mock("../../../src/ui/shell/PxeBoot/PxeBoot", () => ({
  usePxeBoot: () => ({ bootStatus: h.bootStatus }),
}))

const { InvitationChrome } = await import("../../../src/ui/onboarding/InvitationChrome")
const config = () =>
  ({
    endpoints: Object.fromEntries(
      ["node", "l1Rpc", "enclave"].map((kind) => [kind, { source: "default", isDefault: true }]),
    ),
  } as never)

let root: Root
let container: HTMLDivElement
let holds: Store<number>

beforeEach(() => {
  h.bootStatus = "ready"
  holds = memoryStore(0)
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

const mount = (holders: boolean[] = []) =>
  act(async () =>
    root.render(
      <>
        {holders.map((active, i) => active && <EndpointsHold key={i} holds={holds} />)}
        <InvitationChrome page={{ config: config(), endpointHolds: holds } as never}>
          content
        </InvitationChrome>
      </>,
    ),
  )
const pill = () => container.querySelector<HTMLButtonElement>('[data-testid="invite-endpoints"]')

describe("InvitationChrome endpoints pill", () => {
  it("is disabled while the PXE boots, and enabled once the boot has failed", async () => {
    h.bootStatus = "booting"
    await mount()
    expect(pill()!.disabled).toBe(true)
    h.bootStatus = "error"
    await mount()
    expect(pill()!.disabled).toBe(false)
  })

  it("stays disabled until the last of two holders lets go", async () => {
    await mount([true, true])
    await mount([true, false])
    expect(pill()!.disabled).toBe(true)
    await mount([false, false])
    expect(pill()!.disabled).toBe(false)
  })
})
