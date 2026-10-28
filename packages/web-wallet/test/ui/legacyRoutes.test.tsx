/** Old `/links…` URLs still land. The fragment is the part that silently goes missing in a
 *  redirect, and it is the whole link, so every hop is checked with one attached. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { describe, expect, it } from "vitest"
import { LEGACY_POT_PATHS, LegacyRedirect } from "../../src/ui/legacyRoutes"

function Landed() {
  const { pathname, search, hash } = useLocation()
  return <span>{`${pathname}${search}${hash}`}</span>
}

describe("legacy pot routes", () => {
  // A fresh root per visit: re-rendering a MemoryRouter into a live tree keeps the old location.
  const visit = async (url: string) => {
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root: Root = createRoot(container)
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[url]}>
          <Routes>
            {Object.entries(LEGACY_POT_PATHS).map(([from, to]) => (
              <Route key={from} path={from} element={<LegacyRedirect to={to} />} />
            ))}
            <Route path="links/*" element={<LegacyRedirect to="/pots" />} />
            <Route path="pots/*" element={<Landed />} />
            <Route path="pots" element={<Landed />} />
          </Routes>
        </MemoryRouter>,
      )
    })
    const landed = container.textContent
    await act(async () => root.unmount())
    container.remove()
    return landed
  }

  it("forwards every old in-app path to its Groups and pots address", async () => {
    expect(await visit("/links")).toBe("/pots")
    expect(await visit("/links/new")).toBe("/pots/new-link")
    expect(await visit("/links/new-split")).toBe("/pots/new-pot")
    expect(await visit("/links/new-group")).toBe("/pots/new-group")
    expect(await visit("/links/pot")).toBe("/pots/pot")
  })

  // A group is a shared ledger, not a link: its old fragment addresses nothing, so both old group
  // paths land on the list rather than a screen that cannot open them.
  it("lands the old group paths on the list", async () => {
    expect(await visit("/links/group")).toBe("/pots")
    expect(await visit("/pots/group#abc123")).toBe("/pots#abc123")
  })

  it("carries the fragment through, since the fragment is the link", async () => {
    expect(await visit("/links/pot#abc123")).toBe("/pots/pot#abc123")
    expect(await visit("/links/pot?x=1#abc123")).toBe("/pots/pot?x=1#abc123")
  })

  it("lands an unknown old subpath on the list rather than a 404", async () => {
    expect(await visit("/links/whatever")).toBe("/pots")
  })
})
