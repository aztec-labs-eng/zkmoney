/** Guards: a failed PXE boot reports once while the page wallet reads failed. */
import { act, StrictMode } from "react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { memoryStore, type ServiceState } from "@obsidion/front-core"
import type { Page } from "../../../src/app/sessionDeps"
import type { PxeBootTarget } from "../../../src/platform/wallet"
import { PxeBootProvider } from "../../../src/ui/shell/PxeBoot/PxeBoot"
import { pageRoot } from "../../support/page"
import { sessionPage } from "../../support/session"

const container = document.createElement("div")
let root: ReturnType<typeof pageRoot>

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  document.body.append(container)
  root = pageRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

it("reports a failed PXE boot once, through a rerender with a new failure", async () => {
  const page = sessionPage()
  const fireEvent = vi.spyOn(page.analytics, "fireEvent")
  const wallet = memoryStore<ServiceState<never>>({ status: "failed", error: new Error("first") })
  const target = { kind: "pxe", attempts: 1, bootStartedAt: performance.now() } as PxeBootTarget
  await act(async () =>
    root.render(
      <StrictMode>
        <PxeBootProvider pxeBoot={target} page={{ ...page, wallet: wallet.readonly as Page["wallet"] }}>
          <i />
        </PxeBootProvider>
      </StrictMode>,
    ),
  )
  await act(async () => wallet.set({ status: "failed", error: new Error("second") }))
  expect(fireEvent.mock.calls.filter(([event]) => event === "pxe_boot_failed")).toHaveLength(1)
})
