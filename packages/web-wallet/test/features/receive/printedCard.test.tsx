// Guard (privacy): the printed card never carries an address.
import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, it, vi } from "vitest"
import catalogCopy from "@obsidion/wallet-features/errorCatalog.copy"
import type { ErrorModalPayload } from "../../../src/errors/errorModal"
import { onReported, testErrors } from "../../support/errors"

const { PrintedCard, useSaveCard } = await import("../../../src/ui/receive/PrintedCard/PrintedCard")

it("prints only the tag's pay link, never an address", () => {
  const host = document.createElement("div")
  const root = createRoot(host)
  act(() => root.render(<PrintedCard tag="river" />))
  const payload = host.querySelector("svg")!.getAttribute("data-uri")
  expect(payload).toBe("https://river.zk.money")
  expect(host.textContent).toContain("river.zk.money")
  expect(`${payload} ${host.innerHTML}`).not.toMatch(/0x[0-9a-f]{40}/i)
  act(() => root.unmount())
})

it("tells the person the card wasn't saved when its image can't be made", async () => {
  const shown: ErrorModalPayload[] = []
  const unsubscribe = onReported((payload) => shown.push(payload))
  const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"))
  let save!: () => Promise<void>
  function Screen() {
    save = useSaveCard(testErrors().report, "river").save
    return <PrintedCard tag="river" />
  }
  const host = document.body.appendChild(document.createElement("div"))
  const root = createRoot(host)
  try {
    act(() => root.render(<Screen />))
    await act(() => save())
    expect(shown.map((payload) => payload.message)).toEqual([catalogCopy["receive.cardUnsaved"]])
    expect(shown.map((payload) => payload.showReport)).toEqual([true])
  } finally {
    act(() => root.unmount())
    host.remove()
    fetch.mockRestore()
    unsubscribe()
  }
})
