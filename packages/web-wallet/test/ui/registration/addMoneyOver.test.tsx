/** Add money over a page keeps the page's router state and hash, and closing it restores them. */
import { act } from "react"
import type { Root } from "react-dom/client"
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { pageRoot } from "../../support/page"
import {
  asksAddMoney,
  useCloseAddMoney,
  withAddMoney,
  withoutAddMoney,
} from "../../../src/ui/registration/useOpenDeposit"

const PAGE = { request: { id: "r1" }, fullScreen: true }

describe("Add money's router state", () => {
  it("lays Add money over the page's own fields, and takes it off again", () => {
    const over = withAddMoney(PAGE, false)
    expect(over).toEqual({ ...PAGE, addMoney: "pushed" })
    expect(asksAddMoney(over)).toBe(true)
    expect(withoutAddMoney(over)).toEqual(PAGE)
  })

  it("reads a page with no state of its own as none once closed", () => {
    expect(withAddMoney(null, true)).toEqual({ addMoney: "replaced" })
    expect(withoutAddMoney(withAddMoney(undefined, true))).toBeNull()
    expect(asksAddMoney(PAGE)).toBe(false)
  })
})

describe("useCloseAddMoney", () => {
  let root: Root
  let seen: ReturnType<typeof useLocation>
  let close: () => void
  let go: ReturnType<typeof useNavigate>
  beforeEach(() => {
    root = pageRoot(document.createElement("div"))
  })
  afterEach(() => act(() => root.unmount()))

  function Probe() {
    seen = useLocation()
    close = useCloseAddMoney()
    go = useNavigate()
    return null
  }
  const render = (state: unknown) =>
    act(() =>
      root.render(
        <MemoryRouter
          initialEntries={["/home", { pathname: "/contacts/ada", hash: "#pay", state }]}
          initialIndex={1}
        >
          <Probe />
        </MemoryRouter>,
      ),
    )

  it("leaves the entry an opening pushed, so one step back leaves the page", async () => {
    await render(PAGE)
    await act(async () => go(seen, { state: withAddMoney(seen.state, false) }))
    await act(async () => close())
    expect(seen.state).toEqual(PAGE)
    expect(seen.hash).toBe("#pay")
    await act(async () => go(-1))
    expect(seen.pathname).toBe("/home")
  })

  it("closes in place an opening that replaced the entry, keeping the page's state and hash", async () => {
    await render(withAddMoney(PAGE, true))
    await act(async () => close())
    expect(seen).toMatchObject({ pathname: "/contacts/ada", hash: "#pay", state: PAGE })
  })
})
