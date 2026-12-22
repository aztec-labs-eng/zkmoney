import { act } from "react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, expect, it } from "vitest"
import { fixed, memoryStore } from "@obsidion/front-core"
import { AssetGate } from "../../src/App"
import { activeNamespace, namespaceOf } from "../../src/session/session"
import { PxeBootProvider } from "../../src/ui/shell/PxeBoot/PxeBoot"
import { closeTestSession, pageRoot, testCore } from "../support/page"
import { sessionPage } from "../support/session"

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
  closeTestSession()
})

it("wants each new Session's assets without leaving the gate", async () => {
  const page = sessionPage(undefined, { contractService: fixed("contractService", {}) as never })
  const visitor = page.switchTo(activeNamespace(testCore().device))
  await act(async () =>
    root.render(
      <PxeBootProvider pxeBoot={{ kind: "demo" }} page={page}>
        <MemoryRouter initialEntries={["/"]}>
          <Routes>
            <Route element={<AssetGate />}>
              <Route index element={<i />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </PxeBootProvider>,
    ),
  )
  expect(visitor.assetsWanted.get()).toBe(true)

  const account = await act(async () => page.switchTo(namespaceOf("account")))
  expect(account).not.toBe(visitor)
  expect(account.assetsWanted.get()).toBe(true)

  Object.defineProperty(account, "accountRecord", {
    configurable: true,
    value: { view: memoryStore({ value: undefined, loaded: true, failed: true }).readonly },
  })
  const reopened = await act(async () => page.switchTo(account.namespace, {} as never))
  expect(reopened).not.toBe(account)
  expect(reopened.namespace.prefix).toBe(account.namespace.prefix)
  expect(reopened.assetsWanted.get()).toBe(true)
})
