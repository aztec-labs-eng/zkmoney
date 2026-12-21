import assert from "node:assert/strict"
import { test } from "node:test"
import type { EngineContacts } from "@obsidion/mobile-engine/protocol"
import { covers, savesContact, shareWords } from "../../../src/logic/pay/sharePay.ts"

const book = (all: EngineContacts["all"], complete = true): EngineContacts => ({
  all,
  l1Wallets: [],
  recent: [],
  complete,
})
const bo = { tag: "bo", name: "bo", address: "0xb0b0aaaa" }

test("a request's sheet pays who asked, by the name the person saved, else by the @tag", () => {
  const share = { note: "Dinner", splitShare: true as const }
  assert.deepEqual(shareWords("bo", share, undefined), {
    title: "Pay @bo",
    caption: "Your share of Dinner",
    pay: "Pay",
  })
  assert.equal(shareWords("bo", share, book([bo])).title, "Pay @bo")
  assert.equal(shareWords("bo", share, book([{ ...bo, name: "Bo Smith" }])).title, "Pay Bo Smith")
})

test("a split's share reads as the person's share of the bill, and another request by its note", () => {
  const cases = [
    [{ splitShare: true as const }, "Your share"],
    [{ note: "Rent" }, "Rent"],
    [{}, undefined],
  ] as const
  for (const [request, caption] of cases)
    assert.equal(shareWords("bo", request, undefined).caption, caption, JSON.stringify(request))
})

test("a request link's sheet says paying adds its requester, unless the person saved them", () => {
  const adds = "@bo will be added to your contacts."
  const cases = [
    ["an empty book", book([]), "0xB0B0", adds],
    ["a transfer filed them alone", book([{ ...bo, autoAdded: true }]), "0xB0B0", adds],
    ["saved under the @tag", book([{ ...bo, tag: "BO" }]), "0xB0B0", undefined],
    ["saved at the link's account", book([{ ...bo, tag: "bob" }]), "0xB0B0", undefined],
    ["the book not read yet", book([], false), "0xB0B0", undefined],
    ["a contact's request, with no link", book([]), undefined, undefined],
  ] as const
  for (const [name, contacts, pin, line] of cases)
    assert.equal(savesContact(contacts, "bo", pin), line, name)
})

test("the balance pays a request once it is read and holds its amount", () => {
  const dollars = (n: bigint) => ({ atomic: String(n * 10n ** 18n), decimals: 18 })
  assert.equal(covers("31", undefined), false)
  assert.equal(covers("31", dollars(30n)), false)
  assert.equal(covers("31", dollars(31n)), true)
})
