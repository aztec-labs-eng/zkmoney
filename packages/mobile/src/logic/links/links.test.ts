import assert from "node:assert/strict"
import test from "node:test"
import { createLinks } from "./links.ts"

test("a paylink shows until its sheet closes, and the page then drops it", () => {
  const dropped: string[] = []
  const closed: string[] = []
  const links = createLinks((id) => dropped.push(id))
  let heard = 0
  links.subscribe(() => heard++)
  links.claim({ id: "a", onClose: () => closed.push("a") })
  assert.equal(links.get()?.id, "a")
  links.close("b")
  assert.equal(links.get()?.id, "a")
  links.close("a")
  assert.equal(links.get(), undefined)
  assert.deepEqual(dropped, ["a"])
  assert.deepEqual(closed, ["a"])
  assert.equal(heard, 2)
})

test("a newer paylink replaces the one that shows, which closes", () => {
  const dropped: string[] = []
  const closed: string[] = []
  const links = createLinks((id) => dropped.push(id))
  links.claim({ id: "a", onClose: () => closed.push("a") })
  links.claim({ id: "b", onClose: () => closed.push("b") })
  assert.equal(links.get()?.id, "b")
  assert.deepEqual(dropped, ["a"])
  assert.deepEqual(closed, ["a"])
})

test("the same paylink again keeps it open with the new callbacks", () => {
  const dropped: string[] = []
  const links = createLinks((id) => dropped.push(id))
  const browse = () => {}
  links.claim({ id: "a" })
  links.claim({ id: "a", openInBrowser: browse })
  assert.equal(links.get()?.openInBrowser, browse)
  assert.deepEqual(dropped, [])
})

test("a paylink whose claim Wallet carries leaves the sheet, and the page keeps it until it closes", () => {
  const dropped: string[] = []
  const links = createLinks((id) => dropped.push(id))
  links.claim({ id: "a" })
  links.carry("b")
  assert.equal(links.get()?.carried, undefined)
  links.carry("a")
  assert.equal(links.get()?.carried, true)
  assert.deepEqual(dropped, [])
  // Try again on Wallet shows the sheet again on the link the page still holds.
  links.claim({ id: "a" })
  assert.equal(links.get()?.carried, undefined)
  links.carry("a")
  links.close("a")
  assert.equal(links.get(), undefined)
  assert.deepEqual(dropped, ["a"])
})
