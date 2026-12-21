/**
 * The sheet that marks a split's share paid another way: it asks whether a claimed payment arrived,
 * and lets the requester mark a share paid that its payer never said they paid.
 */
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import copy from "@obsidion/wallet-features/splits/SplitScreen/SplitScreen.copy"
import { uiRoot } from "../../support/uiRoot"

vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)

const { ConfirmShareModal } = await import(
  "../../../src/ui/splits/ConfirmShareModal/ConfirmShareModal"
)

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = uiRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

async function open(unclaimed: boolean) {
  const onConfirm = vi.fn()
  const onClose = vi.fn()
  await act(async () =>
    root.render(
      <ConfirmShareModal
        name="Josh"
        amount="$237.50"
        unclaimed={unclaimed}
        busy={false}
        onConfirm={onConfirm}
        onClose={onClose}
      />,
    ),
  )
  const dialog = document.body.textContent ?? ""
  const button = (title: string) =>
    Array.from(document.querySelectorAll<HTMLElement>("button, [role=button]")).find(
      (b) => b.textContent === title,
    )
  return { dialog, button, onConfirm, onClose }
}

it("asks whether a claimed payment arrived", async () => {
  const { dialog, button } = await open(false)
  expect(dialog).toContain(copy.confirmTitle)
  expect(button(copy.yesArrived)).toBeDefined()
  expect(button(copy.markPaid)).toBeUndefined()
})

it("marks an unclaimed share paid only from its Mark paid button", async () => {
  const { dialog, button, onConfirm, onClose } = await open(true)
  expect(dialog).toContain("Mark Josh’s share paid?")
  expect(dialog).toContain("Do this if Josh paid you $237.50 outside zk.money.")
  expect(button(copy.yesArrived)).toBeUndefined()
  await act(async () => button(copy.markPaidCancel)!.click())
  expect(onClose).toHaveBeenCalledOnce()
  expect(onConfirm).not.toHaveBeenCalled()
  await act(async () => button(copy.markPaid)!.click())
  expect(onConfirm).toHaveBeenCalledOnce()
})
