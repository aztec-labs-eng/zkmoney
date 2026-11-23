import assert from "node:assert/strict"
import { test } from "node:test"
import {
  afterFindTag,
  afterPay,
  amountProblem,
  amountText,
  checkAmount,
  confirmRequest,
  EMPTY_FORM,
  payRequest,
  shownAmount,
  readThisLaunch,
  type PayForm,
  type TagCheck,
} from "./pay.ts"

/** $12.50 of a six-decimal token. */
const BALANCE = { atomic: "12500000", decimals: 6 }
const BOB: TagCheck = { status: "payable", tag: "bob", typed: "bob" }
const IDLE: TagCheck = { status: "idle" }
const form = (over: Partial<PayForm>): PayForm => ({ ...EMPTY_FORM, ...over })

test("an amount is dollars and cents above zero, at most the balance it leaves", () => {
  const cases: [string, typeof BALANCE | undefined, ReturnType<typeof checkAmount>][] = [
    ["", BALANCE, "blank"],
    ["  ", BALANCE, "blank"],
    ["12.50", BALANCE, "ok"],
    ["12,5", BALANCE, "ok"],
    ["12.51", BALANCE, "over"],
    ["12.51", undefined, "ok"],
    ["0", BALANCE, "invalid"],
    ["0.00", BALANCE, "invalid"],
    ["1.234", BALANCE, "invalid"],
    ["five", BALANCE, "invalid"],
    ["-1", BALANCE, "invalid"],
    // A token with no decimals: two units hold $2.
    ["2", { atomic: "2", decimals: 0 }, "ok"],
    ["2.01", { atomic: "2", decimals: 0 }, "over"],
  ]
  for (const [text, balance, check] of cases) {
    assert.equal(checkAmount(text, balance), check, `"${text}"`)
  }
})

test("an amount the page cannot take says why, except a zero", () => {
  const cases: [string, ReturnType<typeof amountProblem>][] = [
    ["", undefined],
    ["12.50", undefined],
    ["0", undefined],
    ["0.00", undefined],
    ["5.", undefined],
    ["1,", undefined],
    ["1.234", "places"],
    ["1,234", "places"],
    ["five", "number"],
    ["-1", "number"],
    [".", "number"],
    ["1.2.3", "number"],
  ]
  for (const [text, problem] of cases) {
    assert.equal(amountProblem(text), problem, `"${text}"`)
  }
})

test("a request for zero asks for any amount, as the web wallet's does", () => {
  for (const amount of ["0", "0.00"]) {
    assert.deepEqual(payRequest("request", form({ amount }), IDLE), {
      method: "createRequestLink",
      params: { amount: "" },
    })
  }
  assert.equal(payRequest("request", form({ amount: "1.234" }), IDLE), undefined)
})

test("shows a typed amount as dollars, and keeps only what an amount is written with", () => {
  assert.equal(shownAmount("1234,5"), "$1,234.50")
  assert.equal(amountText("5@bob.5 "), "5.5")
})

test("a lookup's reply says whether the tag can be paid, and which account it names", () => {
  const replies: [Parameters<typeof afterFindTag>[0], TagCheck][] = [
    [{ ok: true, value: { tag: "bob", payable: true } }, BOB],
    [
      { ok: true, value: { tag: "bob", payable: true, address: "0xb0" } },
      { ...BOB, address: "0xb0" },
    ],
    [
      { ok: true, value: { tag: "bob", payable: false } },
      { status: "unknown", tag: "bob", typed: "bob" },
    ],
    [{ ok: false, failure: { code: "name.invalid" } }, { status: "invalid" }],
    [
      { ok: false, failure: { code: "wallet.notReady" } },
      { status: "failed", failure: { code: "wallet.notReady" } },
    ],
  ]
  for (const [reply, check] of replies) assert.deepEqual(afterFindTag(reply, "bob"), check)
})

test("the form asks the page for a send, a paylink or a request link", () => {
  // The page folds a typed tag its own way, so the app compares the text, not the tag.
  const typed = "@Bob.zk.money"
  const send = form({ amount: "5,5", tag: ` ${typed}`, note: " lunch " })
  assert.deepEqual(payRequest("send", send, { ...BOB, typed }, BALANCE), {
    method: "send",
    params: { amount: "5.50", tag: "bob", note: "lunch" },
  })
  assert.deepEqual(payRequest("send", form({ amount: "3", target: "link" }), IDLE, BALANCE), {
    method: "createPaylink",
    params: { amount: "3.00" },
  })
  // A request leaves the balance alone, and may ask for any amount.
  assert.deepEqual(payRequest("request", form({ amount: "", tag: "bob" }), BOB), {
    method: "createRequestLink",
    params: { amount: "" },
  })
  assert.deepEqual(payRequest("request", form({ amount: "5000" }), IDLE, BALANCE), {
    method: "createRequestLink",
    params: { amount: "5000.00" },
  })
  // A request sends nothing, so fees above the ClaimFPC's cap leave it alone.
  assert.deepEqual(payRequest("request", form({ amount: "5" }), IDLE, BALANCE, true), {
    method: "createRequestLink",
    params: { amount: "5.00" },
  })
})

test("a payment spends from no figure an earlier launch stored until a read confirms it", () => {
  const figure = { ...BALANCE, symbol: "USDC", complete: true, syncing: false, progress: null }
  assert.equal(readThisLaunch({ ...figure, updating: true }), undefined)
  assert.deepEqual(readThisLaunch({ ...figure, updating: false }), { ...figure, updating: false })
  assert.equal(readThisLaunch(undefined), undefined)
})

test("a form that cannot be sent asks for nothing", () => {
  const cases: [string, Parameters<typeof payRequest>][] = [
    [
      "a tag still being looked up",
      ["send", form({ amount: "5", tag: "bob" }), { status: "checking" }, BALANCE],
    ],
    [
      "a tag nobody registered",
      [
        "send",
        form({ amount: "5", tag: "bob" }),
        { status: "unknown", tag: "bob", typed: "bob" },
        BALANCE,
      ],
    ],
    // Never a paylink in its place.
    ["a tag edited since its lookup", ["send", form({ amount: "5", tag: "bobby" }), BOB, BALANCE]],
    ["more than the balance", ["send", form({ amount: "13", tag: "bob" }), BOB, BALANCE]],
    ["no amount", ["send", form({ amount: "", tag: "bob" }), BOB, BALANCE]],
    ["a balance not read yet", ["send", form({ amount: "5", tag: "bob" }), BOB, undefined]],
    ["a paylink over the balance", ["send", form({ amount: "13", target: "link" }), IDLE, BALANCE]],
    ["a request for text that is no amount", ["request", form({ amount: "x" }), IDLE, BALANCE]],
    [
      "a send while network fees are above the ClaimFPC's cap",
      ["send", form({ amount: "5", tag: "bob" }), BOB, BALANCE, true],
    ],
    [
      "a paylink while network fees are above the ClaimFPC's cap",
      ["send", form({ amount: "5", target: "link" }), IDLE, BALANCE, true],
    ],
  ]
  for (const [name, args] of cases) assert.equal(payRequest(...args), undefined, name)
})

test("a review confirms a paylink once the page says whether it carries a voucher, and asks for one when it can", () => {
  const paylink = payRequest("send", form({ amount: "3", target: "link" }), IDLE, BALANCE)
  const send = payRequest("send", form({ amount: "3", tag: "bob" }), BOB, BALANCE)
  assert.equal(confirmRequest(paylink, undefined), undefined)
  for (const voucher of [true, false]) {
    assert.deepEqual(confirmRequest(paylink, voucher), {
      method: "createPaylink",
      params: { amount: "3.00", voucher },
    })
  }
  // A send to a name has no voucher to wait for.
  assert.deepEqual(confirmRequest(send, undefined), send)
  assert.equal(confirmRequest(undefined, true), undefined)
})

test("a reply ends as what was made, a failure, or nothing for a closed passkey sheet", () => {
  const send = payRequest("send", form({ amount: "5", tag: "bob" }), BOB, BALANCE)!
  const paylink = payRequest("send", form({ amount: "5", target: "link" }), IDLE, BALANCE)!
  const asking = payRequest("request", form({ amount: "5" }), IDLE)!
  const url = "https://wallet.test/link#a"

  assert.deepEqual(afterPay(send, { ok: true, value: { txHash: "0x1" } }), {
    outcome: { kind: "sent", tag: "bob" },
  })
  assert.deepEqual(afterPay(paylink, { ok: true, value: { txHash: "0x1", url } }), {
    outcome: { kind: "link", url, asks: false },
  })
  assert.deepEqual(afterPay(asking, { ok: true, value: { url } }), {
    outcome: { kind: "link", url, asks: true },
  })
  assert.deepEqual(afterPay(send, { ok: false, failure: { code: "tx.failed" } }), {
    failure: { code: "tx.failed" },
  })
  assert.deepEqual(afterPay(send, { ok: false, failure: { code: "aborted" } }), {})
})
