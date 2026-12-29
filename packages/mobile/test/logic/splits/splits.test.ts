import assert from "node:assert/strict"
import { test } from "node:test"
import {
  addHint,
  cutToBytes,
  NO_PLACE_KEYS,
  splitFailureWords,
  syncPlaceKeys,
} from "../../../src/logic/splits/splits.ts"

test("a refused @tag is named in the failure, and any other failure takes the line", () => {
  const words = { byCode: { "tx.timeout": "slow" }, unreachable: "no network", fallback: "oops" }
  const failed = (failure: Parameters<typeof splitFailureWords>[0]) =>
    splitFailureWords(failure, "line", words, "@{tag} is gone")
  assert.equal(failed({ code: "contact.unregistered", data: { tag: "noor" } }), "@noor is gone")
  assert.equal(failed({ code: "tx.timeout" }), "slow")
  assert.equal(failed({ code: "unknown" }), "line")
  assert.equal(failed({}), "line")
})

test("a note is cut to its bytes, never inside a character", () => {
  assert.equal(cutToBytes("pizza", 5), "pizza")
  assert.equal(cutToBytes("pizza 🍕", 9), "pizza ")
  assert.equal(cutToBytes("pizza 🍕", 10), "pizza 🍕")
})

test("a plain name shows only a tag the registry finds; a @tag shows its search too", () => {
  const none = () => false
  const offer = { kind: "add-offer", tag: "noor", address: "0x1" } as const
  assert.deepEqual(addHint("noor", offer, none, 0), { kind: "found", tag: "noor" })
  assert.equal(addHint("noor", { kind: "looking-up" }, none, 0), undefined)
  assert.deepEqual(addHint("@noor", { kind: "looking-up" }, none, 0), { kind: "looking" })
  assert.deepEqual(addHint("@nobody", { kind: "not-found", tag: "nobody" }, none, 0), {
    kind: "notFound",
  })
  assert.deepEqual(addHint("@kit", { kind: "not-upgraded", tag: "kit" }, none, 0), {
    kind: "found",
    tag: "kit",
  })
  assert.equal(
    addHint("@noor", offer, () => true, 0),
    undefined,
  )
})

test("a @tag's search shows nothing while a contact it matches shows", () => {
  assert.equal(
    addHint("@no", { kind: "looking-up" }, () => false, 1),
    undefined,
  )
  assert.equal(
    addHint("@no", { kind: "not-found", tag: "no" }, () => false, 1),
    undefined,
  )
})

test("syncPlaceKeys keeps stable keys on mid-list removal in custom mode and trims the tail in even mode", () => {
  const three = syncPlaceKeys(NO_PLACE_KEYS, 3, true)
  assert.deepEqual(three.ids, [0, 1, 2])
  // Referential identity when unchanged.
  assert.equal(syncPlaceKeys(three, 3, true), three)

  // Removing row 0 in custom mode keeps row 1 and row 2's keys intact.
  const queued = { ...three, pendingRemoves: [{ index: 0 }] }
  const afterRemove = syncPlaceKeys(queued, 2, true)
  assert.deepEqual(afterRemove.ids, [1, 2])
  assert.deepEqual(afterRemove.pendingRemoves, [])

  // In even mode, shrinking drops from the tail and clears any stale pendingRemoves.
  const evenTrimmed = syncPlaceKeys({ ...three, pendingRemoves: [{ index: 0 }] }, 2, false)
  assert.deepEqual(evenTrimmed.ids, [0, 1])
  assert.deepEqual(evenTrimmed.pendingRemoves, [])
})
