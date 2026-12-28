import assert from "node:assert/strict"
import { test } from "node:test"
import {
  afterAsk,
  afterFindTag,
  afterPay,
  amountProblem,
  amountText,
  arrivalAsk,
  atomicAmount,
  checkAmount,
  contactRequest,
  EMPTY_FORM,
  gasFits,
  payRequest,
  shownAmount,
  withGas,
  type PayForm,
  type TagCheck,
} from "../../../src/logic/pay/pay.ts"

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

test("a typed amount in base units, as a fee is compared with it", () => {
  assert.equal(atomicAmount("12,5", 6), 12_500_000n)
  assert.equal(atomicAmount("0.01", 18), 10n ** 16n)
  for (const text of ["", "0", "1.234", "abc"]) assert.equal(atomicAmount(text, 6), undefined, text)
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

test("a request to a contact asks for an amount above zero, with its note trimmed", () => {
  assert.deepEqual(contactRequest({ amount: "10,5", note: " rent " }, "alice"), {
    tag: "alice",
    amount: "10.50",
    note: "rent",
  })
  assert.deepEqual(contactRequest({ amount: "3", note: "  " }, "alice"), {
    tag: "alice",
    amount: "3.00",
  })
  for (const amount of ["", "0", "0.00", "1.234", "ten"]) {
    assert.equal(contactRequest({ amount, note: "" }, "alice"), undefined, `"${amount}"`)
  }
})

test("a request's reply closes its sheet once the contact has it, and else says what went wrong", () => {
  assert.equal(afterAsk({ ok: true, value: null }), "sent")
  assert.deepEqual(afterAsk({ ok: false, failure: { code: "contact.cannotReceive" } }), {
    failure: { code: "contact.cannotReceive" },
  })
  // The sheet stopped it as it closed: nothing is left to say.
  assert.deepEqual(afterAsk({ ok: false, failure: { code: "aborted" } }), {})
})

test("a mistyped amount is never over the balance, so the amount step says one or the other", () => {
  for (const amount of ["five", "1.234", "12.5.0", "99999999.999", "$3"]) {
    assert.ok(amountProblem(amount), amount)
    assert.equal(checkAmount(amount, BALANCE), "invalid", amount)
  }
})

test("shows a typed amount as dollars, and keeps only what an amount is written with", () => {
  assert.equal(shownAmount("1234,5"), "$1,234.50")
  assert.equal(amountText("5@bob.5 "), "5.5")
})

test("an amount typed from its separator gets the zero before it, and then reads as one", () => {
  const cases: [string, string, ReturnType<typeof checkAmount>][] = [
    [".", "0.", "invalid"],
    [",", "0,", "invalid"],
    [".3", "0.3", "ok"],
    [",3", "0,3", "ok"],
    [".05", "0.05", "ok"],
    [".345", "0.345", "invalid"],
  ]
  for (const [typed, kept, check] of cases) {
    const amount = amountText(typed)
    assert.equal(amount, kept, `"${typed}"`)
    assert.equal(checkAmount(amount, BALANCE), check, `"${typed}"`)
  }
  assert.equal(amountProblem(amountText(".")), undefined)
  assert.equal(shownAmount(amountText(",3")), "$0.30")
  assert.deepEqual(contactRequest({ amount: amountText(".3"), note: "" }, "alice"), {
    tag: "alice",
    amount: "0.30",
  })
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
    [
      { ok: true, value: { tag: "bob", payable: false, notUpgraded: true } },
      { status: "notUpgraded", tag: "bob", typed: "bob" },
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
  // A send that pays a contact's request carries its id, so the page settles that request.
  assert.deepEqual(payRequest("send", { ...send, requestId: "r1" }, { ...BOB, typed }, BALANCE), {
    method: "send",
    params: { amount: "5.50", tag: "bob", note: "lunch", requestId: "r1" },
  })
  // One that pays a request link also carries the account the link was made for, which the page checks.
  const pinned = { ...send, requestId: "r1", requesterPin: "0xb0b" }
  assert.deepEqual(payRequest("send", pinned, { ...BOB, typed }, BALANCE), {
    method: "send",
    params: { amount: "5.50", tag: "bob", note: "lunch", requestId: "r1", requesterPin: "0xb0b" },
  })
  assert.deepEqual(payRequest("send", form({ amount: "3", target: "link" }), IDLE, BALANCE), {
    method: "createPaylink",
    params: { amount: "3.00" },
  })
  // A withdrawal drops the note.
  const address = `0x${"ab".repeat(20)}`
  const withdraw = form({ amount: "3", target: "address", address, fee: "50000", note: "rent" })
  assert.deepEqual(payRequest("send", withdraw, IDLE, BALANCE), {
    method: "withdraw",
    params: { amount: "3.00", address },
  })
  // To another chain it waits for the quote of what lands, and carries it for the page to check.
  const bridged = { ...withdraw, chainId: 8453 }
  assert.equal(payRequest("send", bridged, IDLE, BALANCE), undefined)
  assert.deepEqual(payRequest("send", { ...bridged, lands: "2900000" }, IDLE, BALANCE), {
    method: "withdraw",
    params: { amount: "3.00", address, chainId: 8453, lands: "2900000" },
  })
  // The coin picked there goes with it for the page to bridge.
  assert.deepEqual(
    payRequest("send", { ...bridged, lands: "2900000", coin: "USDT" }, IDLE, BALANCE),
    {
      method: "withdraw",
      params: { amount: "3.00", address, chainId: 8453, lands: "2900000", coin: "USDT" },
    },
  )
  // DAI is the page's default, so only a swapped coin goes with it.
  assert.deepEqual(payRequest("send", { ...withdraw, coin: "DAI" }, IDLE, BALANCE), {
    method: "withdraw",
    params: { amount: "3.00", address },
  })
  assert.deepEqual(payRequest("send", { ...withdraw, coin: "USDC" }, IDLE, BALANCE), {
    method: "withdraw",
    params: { amount: "3.00", address, coin: "USDC" },
  })
  // A fast exit passes its proverTip; a zero tip is omitted.
  assert.deepEqual(payRequest("send", { ...withdraw, proverTip: "0" }, IDLE, BALANCE), {
    method: "withdraw",
    params: { amount: "3.00", address },
  })
  assert.deepEqual(
    payRequest("send", { ...withdraw, coin: "USDC", proverTip: "500000" }, IDLE, BALANCE),
    {
      method: "withdraw",
      params: { amount: "3.00", address, coin: "USDC", proverTip: "500000" },
    },
  )
  // Another chain's fast exit carries its tip too.
  assert.deepEqual(
    payRequest("send", { ...bridged, lands: "2900000", proverTip: "500000" }, IDLE, BALANCE),
    {
      method: "withdraw",
      params: { amount: "3.00", address, chainId: 8453, lands: "2900000", proverTip: "500000" },
    },
  )
  // A request leaves the balance alone, and may ask for any amount.
  assert.deepEqual(payRequest("request", form({ amount: "", tag: "bob" }), BOB), {
    method: "createRequestLink",
    params: { amount: "" },
  })
  assert.deepEqual(payRequest("request", form({ amount: "5000" }), IDLE, BALANCE), {
    method: "createRequestLink",
    params: { amount: "5000.00" },
  })
})

test("the sheet prices a USDC or USDT withdrawal while its form shows, a failed attempt's included", () => {
  const address = `0x${"ab".repeat(20)}`
  const usdc = { method: "withdraw", params: { amount: "3.00", address, coin: "USDC" } } as const
  const fastUsdc = {
    method: "withdraw",
    params: { amount: "3.00", address, coin: "USDC", proverTip: "500000" },
  } as const
  assert.deepEqual(arrivalAsk(usdc, true), { amount: "3.00", address, coin: "USDC" })
  assert.deepEqual(arrivalAsk(fastUsdc, true), {
    amount: "3.00",
    address,
    coin: "USDC",
    proverTip: "500000",
  })
  const cases: [string, Parameters<typeof arrivalAsk>][] = [
    ["while the payment runs", [usdc, false]],
    ["for DAI", [{ method: "withdraw", params: { amount: "3.00", address } }, true]],
    [
      "for another chain, whose quote prices it",
      [{ method: "withdraw", params: { ...usdc.params, chainId: 8453, lands: "2900000" } }, true],
    ],
    ["for a send", [{ method: "send", params: { amount: "3.00", tag: "bob" } }, true]],
    ["for a form that cannot be sent", [undefined, true]],
  ]
  for (const [when, args] of cases) assert.equal(arrivalAsk(...args), undefined, when)
})

test("ETH for gas rides on top of an Ethereum withdrawal, and is priced with what lands", () => {
  const address = `0x${"ab".repeat(20)}`
  // $1 of the six-decimal balance, beside a $3 withdrawal.
  const withdraw = form({ amount: "3", target: "address", address, fee: "50000", gas: "1000000" })
  const request = payRequest("send", withdraw, IDLE, BALANCE)
  assert.deepEqual(request, {
    method: "withdraw",
    params: { amount: "3.00", address, gas: "1000000" },
  })
  // Even as DAI, what lands is priced: the gas share goes through the executor's swap.
  assert.deepEqual(arrivalAsk(request, true), {
    amount: "3.00",
    address,
    coin: "DAI",
    gas: "1000000",
  })
  // The gas has to fit beside the amount: $12 and $1 is over a $12.50 balance.
  assert.equal(payRequest("send", { ...withdraw, amount: "12" }, IDLE, BALANCE), undefined)
  // It has to fit in the withdrawal limit too: $3 and $1 is at a $4 limit, and over one of $3.99.
  assert.equal(gasFits("3", 1_000_000n, BALANCE, "4000000"), true)
  assert.equal(gasFits("3", 1_000_000n, BALANCE, "3990000"), false)
  // None carries no gas.
  assert.deepEqual(payRequest("send", { ...withdraw, gas: "0" }, IDLE, BALANCE), {
    method: "withdraw",
    params: { amount: "3.00", address },
  })
})

const DAI = 10n ** 18n

test("the total is the amount with the ETH for gas on top", () => {
  const cases: [string, bigint, string][] = [
    ["25", 5n * DAI, "$30.00"],
    ["1234,5", DAI, "$1,235.50"],
    ["25", 0n, "$25.00"],
  ]
  for (const [amount, gas, total] of cases) assert.equal(shownAmount(withGas(amount, gas)), total)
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
      "a withdrawal before its fee is known",
      ["send", form({ amount: "3", target: "address", address: "0xa" }), IDLE, BALANCE],
    ],
    [
      "a withdrawal no larger than its fee",
      [
        "send",
        form({ amount: "0.05", target: "address", address: "0xa", fee: "50000" }),
        IDLE,
        BALANCE,
      ],
    ],
  ]
  for (const [name, args] of cases) assert.equal(payRequest(...args), undefined, name)
})

test("a reply ends as what was made, a failure, or nothing for a closed passkey sheet", () => {
  const send = payRequest("send", form({ amount: "5", tag: "bob" }), BOB, BALANCE)!
  const paylink = payRequest("send", form({ amount: "5", target: "link" }), IDLE, BALANCE)!
  const asking = payRequest("request", form({ amount: "5" }), IDLE)!
  const url = "https://wallet.test/link#a"

  assert.deepEqual(afterPay(send, { ok: true, value: { txHash: "0x1" } }), {
    outcome: { kind: "sent" },
  })
  assert.deepEqual(afterPay(paylink, { ok: true, value: { txHash: "0x1", url } }), {
    outcome: { kind: "link", url, asks: false },
  })
  assert.deepEqual(afterPay(asking, { ok: true, value: { url, id: "request-1" } }), {
    outcome: { kind: "link", url, asks: true },
  })
  assert.deepEqual(afterPay(send, { ok: false, failure: { code: "tx.failed" } }), {
    failure: { code: "tx.failed" },
  })
  assert.deepEqual(afterPay(send, { ok: false, failure: { code: "aborted" } }), {})
  const move = { method: "moveSavings", params: { direction: "out", amount: "500.00" } } as const
  assert.deepEqual(afterPay(move, { ok: true, value: { txHash: "0x1" } }), {
    outcome: { kind: "sent" },
  })
})
