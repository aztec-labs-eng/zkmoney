import assert from "node:assert/strict"
import { test } from "node:test"
import type { EngineContacts } from "@obsidion/mobile-engine/protocol"
import {
  covers,
  fixedRequestAmount,
  savesRequester,
  shareLine,
} from "../../../src/logic/pay/sharePay.ts"

const book = (all: EngineContacts["all"], complete = true): EngineContacts => ({
  all,
  l1Wallets: [],
  recent: [],
  complete,
})
const bo = { tag: "bo", name: "bo", address: "0xb0b0aaaa" }
const words = { yourShareOf: "Your share of {note}", yourShare: "Your share" }

test("a split's share reads as the person's share of the bill, and another request by its note", () => {
  const cases = [
    [{ note: "Dinner", splitShare: true as const }, "Your share of Dinner"],
    [{ splitShare: true as const }, "Your share"],
    [{ note: "Rent" }, "Rent"],
    [{}, undefined],
  ] as const
  for (const [request, line] of cases)
    assert.equal(shareLine(request, words), line, JSON.stringify(request))
})

test("paying a request link adds its requester, unless the person saved them", () => {
  const cases = [
    ["an empty book", book([]), "0xB0B0", true],
    ["a transfer filed them alone", book([{ ...bo, autoAdded: true }]), "0xB0B0", true],
    ["saved under the @tag", book([{ ...bo, tag: "BO" }]), "0xB0B0", false],
    ["saved at the link's account", book([{ ...bo, tag: "bob" }]), "0xB0B0", false],
    ["the book not read yet", book([], false), "0xB0B0", false],
    ["a contact's request, with no link", book([]), undefined, false],
  ] as const
  for (const [name, contacts, pin, adds] of cases)
    assert.equal(savesRequester(contacts, "bo", pin), adds, name)
})

test("the balance pays a request once it is read and holds its amount", () => {
  const dollars = (n: bigint) => ({ atomic: String(n * 10n ** 18n), decimals: 18 })
  assert.equal(covers("31", undefined), false)
  assert.equal(covers("31", dollars(30n)), false)
  assert.equal(covers("31", dollars(31n)), true)
})

test("a request's fixed amount keeps two decimal places, and zero or blank asks for one", () => {
  const cases = [
    ["20", "20.00"],
    ["12.5", "12.50"],
    ["31.05", "31.05"],
    ["0", undefined],
    ["", undefined],
    [undefined, undefined],
  ] as const
  for (const [amount, shown] of cases) assert.equal(fixedRequestAmount(amount), shown)
})
