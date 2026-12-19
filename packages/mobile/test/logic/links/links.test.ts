import assert from "node:assert/strict"
import test from "node:test"
import { createLinks } from "../../../src/logic/links/links.ts"

test("a paylink shows until its sheet closes, and the page then drops it", () => {
  const dropped: string[] = []
  const closed: string[] = []
  const read: string[] = []
  const links = createLinks(
    (id) => dropped.push(id),
    (id) => read.push(id),
  )
  let heard = 0
  links.subscribe(() => heard++)
  links.show({ kind: "paylink", id: "a", onClose: () => closed.push("a") })
  assert.equal(links.get()?.id, "a")
  assert.deepEqual(read, ["a"])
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
  const links = createLinks(
    (id) => dropped.push(id),
    () => {},
  )
  links.show({ kind: "paylink", id: "a", onClose: () => closed.push("a") })
  links.show({ kind: "paylink", id: "b", onClose: () => closed.push("b") })
  assert.equal(links.get()?.id, "b")
  assert.deepEqual(dropped, ["a"])
  assert.deepEqual(closed, ["a"])
})

test("the same paylink again keeps it open with the new callbacks", () => {
  const dropped: string[] = []
  const read: string[] = []
  const links = createLinks(
    (id) => dropped.push(id),
    (id) => read.push(id),
  )
  const browse = () => {}
  links.show({ kind: "paylink", id: "a" })
  links.show({ kind: "paylink", id: "a", openInBrowser: browse })
  assert.equal(links.get()?.openInBrowser, browse)
  assert.deepEqual(dropped, [])
  assert.deepEqual(read, ["a"])
})

test("a link that comes while the pay sheet holds a payment waits, then shows once it closes", () => {
  const dropped: string[] = []
  const read: string[] = []
  const links = createLinks(
    (id) => dropped.push(id),
    (id) => read.push(id),
  )
  let heard = 0
  links.subscribe(() => heard++)
  links.hold(true)
  links.show({ kind: "request", id: "a" })
  assert.equal(links.get(), undefined)
  // A newer link replaces the one that waits, as it would one that shows.
  links.show({ kind: "paylink", id: "b" })
  assert.equal(links.get(), undefined)
  assert.deepEqual(dropped, ["a"])
  assert.deepEqual(read, [])
  links.hold(false)
  assert.equal(links.get()?.id, "b")
  assert.deepEqual(read, ["b"])
  assert.equal(heard, 4)
})

test("a paylink whose claim Wallet carries leaves the sheet, and the page keeps it until it closes", () => {
  const dropped: string[] = []
  const links = createLinks(
    (id) => dropped.push(id),
    () => {},
  )
  links.show({ kind: "paylink", id: "a" })
  links.carry("b")
  assert.equal(links.get()?.carried, undefined)
  links.carry("a")
  assert.equal(links.get()?.carried, true)
  assert.deepEqual(dropped, [])
  // Try again on the payment notice shows the sheet again on the link the page still holds.
  links.show({ kind: "paylink", id: "a" })
  assert.equal(links.get()?.carried, undefined)
  links.carry("a")
  links.close("a")
  assert.equal(links.get(), undefined)
  assert.deepEqual(dropped, ["a"])
})
test("a carried claim's link stays unread once the pay sheet releases it", () => {
  const read: string[] = []
  const links = createLinks(
    () => {},
    (id) => read.push(id),
  )
  links.show({ kind: "paylink", id: "a" })
  links.carry("a")
  links.hold(true)
  assert.equal(links.get(), undefined)
  links.hold(false)
  assert.equal(links.get()?.carried, true)
  assert.deepEqual(read, ["a"])
})
