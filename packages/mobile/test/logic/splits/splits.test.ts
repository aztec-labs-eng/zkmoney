import assert from "node:assert/strict"
import { test } from "node:test"
import { addHint, cutToBytes, splitFailureWords } from "../../../src/logic/splits/splits.ts"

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
