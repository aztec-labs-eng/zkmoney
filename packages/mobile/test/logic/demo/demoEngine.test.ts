import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import type { ActivityItem } from "@obsidion/mobile-engine/protocol"
import { afterAsk, contactRequest, payRequest } from "../../../src/logic/pay/pay.ts"
import {
  paymentNotice,
  paymentOf,
  paymentRow,
  retryOf,
} from "../../../src/logic/payment/payment.ts"
import { openRequestLink } from "../../../src/logic/activity/activity.ts"
import { shortAddress } from "../../../src/logic/withdraw/withdraw.ts"
import { copy } from "../../../src/logic/demo/demo.copy.ts"
import {
  createDemoEngineClient,
  REFUSED,
  STEPS,
  type DemoClock,
} from "../../../src/logic/demo/demoEngine.ts"
import {
  ACCOUNT,
  FAILING_TAG,
  figureOf,
  PEOPLE,
  titleOf,
} from "../../../src/logic/demo/demoState.ts"
import type { WalletState } from "../../../src/logic/engineClient/engineClient.ts"

const NOW = Date.UTC(2026, 10, 23, 12)
const DEMO = resolve(dirname(fileURLToPath(import.meta.url)), "../../../src/logic/demo")
const LOGIC = resolve(DEMO, "..")
const kai = PEOPLE.find((p) => p.tag === "kai-rivers")!

/** A clock whose waits end only when the test ticks it. */
function manualClock() {
  let now = NOW
  const waiting: (() => void)[] = []
  const clock: DemoClock = {
    now: () => now,
    wait: (ms) =>
      new Promise((resolve) =>
        waiting.push(() => {
          now += ms
          resolve()
        }),
      ),
  }
  return {
    clock,
    /** Ends every wait so far, and lets the demo run until it waits again. */
    async tick(times = 1) {
      for (let i = 0; i < times; i++) {
        for (const go of waiting.splice(0)) go()
        await new Promise((resolve) => setImmediate(resolve))
      }
    },
  }
}

function demo() {
  const { clock, tick } = manualClock()
  const client = createDemoEngineClient(clock)
  const account = () => client.getState()!.account!
  /** The payment's step at each change, `none` once it has gone. */
  const steps: string[] = []
  client.payment.subscribe(() => steps.push(client.payment.get()?.step ?? "none"))
  return { client, tick, account, steps }
}

const balanceOf = (state: WalletState | undefined) => BigInt(state!.account!.balance!.atomic)

/** Every link the demo shows: on a host that resolves nowhere, with no name or address in it. */
function assertDemoLink(url: string) {
  const { hostname, pathname } = new URL(url)
  assert.ok(hostname.endsWith(".invalid"), url)
  assert.doesNotMatch(hostname, /(^|\.)zk\.money$/, url)
  assert.doesNotMatch(pathname, /^\/(pay\/|link)/, url)
  assert.doesNotMatch(url, /0x[0-9a-f]{8,}/i, url)
  const segments = pathname.split("/")
  for (const tag of [ACCOUNT.tag, ...PEOPLE.map((p) => p.tag)]) {
    assert.ok(!segments.includes(tag), url)
  }
}

test("a send runs its steps on timers, answers once the node would have it, then lands", async () => {
  const { client, tick, account, steps } = demo()
  const before = balanceOf(client.getState())
  const reply = client.requestSigned("send", { tag: "@ada-lumen", amount: "24.00", note: "Lunch" })
  await tick(STEPS.length)
  const sent = await reply
  assert.ok(sent.ok)
  assert.equal(client.payment.get()?.step, "sent")
  assert.equal(balanceOf(client.getState()), before)
  assert.deepEqual(paymentNotice(client.payment.get(), account().activity, false, NOW), {
    amount: "$24.00",
    tag: "ada-lumen",
    kind: "sent",
  })

  await tick()
  assert.deepEqual(steps, [...STEPS.map(([step]) => step), "sent", "none"])
  assert.equal(balanceOf(client.getState()), before - 24_000_000_000_000_000_000n)
  const [{ row, ...landed }] = account().activity!.items
  assert.equal(row.amount, landed.amount)
  assert.deepEqual(
    { ...landed, id: "", ts: 0 },
    {
      id: "",
      ts: 0,
      direction: "out",
      pending: false,
      title: titleOf("ada-lumen"),
      amount: figureOf("24.00", "-"),
      kind: "transfer",
      state: "success",
      counterparty: { tag: "ada-lumen", address: PEOPLE[0]!.address },
      note: "Lunch",
      filed: { type: "sent", status: "completed" },
    },
  )
  // Wallet shows the landed transfer's row alone, not the payment's beside it.
  assert.equal(paymentRow(client.payment.get(), account().activity, NOW, copy.row), undefined)
  assert.equal(account().contacts!.recent[0], "ada-lumen")
})

test("a demo paylink carries its link from its first step, the one its reply holds", async () => {
  const { client, tick } = demo()
  const reply = client.requestSigned("createPaylink", { amount: "5.00" })
  await tick()
  const early = client.payment.get()?.url
  assert.ok(early)
  assertDemoLink(early)
  await tick(STEPS.length)
  const answer = await reply
  assert.ok(answer.ok)
  assert.equal(answer.value.url, early)
})

test("the passkey step is simulated: the demo has no module to ask, and steps through it", async () => {
  assert.ok(STEPS.some(([step]) => step === "passkey"))
  const { client, tick, steps } = demo()
  const reply = client.requestSigned("createPaylink", { amount: "5.00" })
  await tick(2)
  assert.deepEqual(steps.slice(0, 3), ["preparing", "passkey", "proving"])
  await tick(STEPS.length)
  assert.ok((await reply).ok)
})

test("paying a name outside the book files them as a saved contact", async () => {
  const { client, tick, account } = demo()
  const reply = client.requestSigned("send", { tag: kai.tag, amount: "1.00" })
  await tick(STEPS.length + 1)
  assert.ok((await reply).ok)
  const filed = account().contacts!.all.find((c) => c.tag === kai.tag)
  assert.deepEqual(filed, { tag: kai.tag, name: kai.tag, address: kai.address })
})

test("a payment over the balance, a bad amount or a name nobody holds is refused at once", async () => {
  const { client } = demo()
  const before = client.getState()
  const cases = [
    [client.requestSigned("send", { tag: "bo-marsh", amount: "1000000.00" }), "tx.failed"],
    [client.requestSigned("createPaylink", { amount: "0" }), "invariant"],
    [client.requestSigned("send", { tag: "nobody-here", amount: "1.00" }), "contact.unregistered"],
  ] as const
  for (const [reply, code] of cases) {
    const answer = await reply
    assert.ok(!answer.ok)
    assert.equal(answer.failure.code, code)
  }
  assert.equal(client.getState(), before)
})

test("demo serves a stable fasterOffer store and deducts proverTip from withdrawal arrival quotes", async () => {
  const { client } = demo()
  const storeA = client.store("fasterOffer")
  const storeB = client.store("fasterOffer")
  assert.equal(storeA, storeB)
  const offer = storeA.get()
  assert.equal(offer?.loading, false)
  assert.ok(offer?.faster)
  const tip = offer.faster.proverTip
  const address = "0x8ba1f109551bD432803012645Ac136ddd64DBA72"
  const standard = await client.request("quoteWithdrawalArrival", {
    address,
    amount: "10.00",
    coin: "USDC",
  })
  const fast = await client.request("quoteWithdrawalArrival", {
    address,
    amount: "10.00",
    coin: "USDC",
    proverTip: tip,
  })
  const fee = 50_000_000_000_000_000n
  assert.deepEqual(standard, {
    ok: true,
    value: { atomic: "9950000", decimals: 6, fee: fee.toString() },
  })
  assert.deepEqual(fast, {
    ok: true,
    value: { atomic: "9450000", decimals: 6, fee: (fee + BigInt(tip)).toString() },
  })
  const tooSmall = await client.request("quoteWithdrawalArrival", {
    address,
    amount: "0.50",
    coin: "USDC",
    proverTip: tip,
  })
  assert.deepEqual(tooSmall, { ok: true, value: null })
  // Another chain's bridge takes its dollar and the tip.
  const bridged = { address, chainId: 8453, amount: "10.00" }
  assert.deepEqual(await client.request("quoteWithdrawal", { ...bridged, proverTip: tip }), {
    ok: true,
    value: {
      valid: true,
      firstTime: true,
      ownFee: "50000000000000000",
      fee: "1500000000000000000",
      lands: { atomic: "8500000", decimals: 6, symbol: "USDC" },
    },
  })
  assert.deepEqual(
    await client.request("quoteWithdrawal", { ...bridged, amount: "1.50", proverTip: tip }),
    {
      ok: true,
      value: {
        valid: true,
        firstTime: true,
        ownFee: "50000000000000000",
        minimum: "1510000000000000000",
      },
    },
  )
})

test("one payment runs at a time, until it lands", async () => {
  const { client, tick } = demo()
  const first = client.requestSigned("send", { tag: "bo-marsh", amount: "2.00" })
  const second = await client.requestSigned("createPaylink", { amount: "2.00" })
  assert.ok(!second.ok)
  assert.equal(second.failure.code, "operation.running")
  await tick(STEPS.length)
  assert.ok((await first).ok)
  const third = await client.requestSigned("createPaylink", { amount: "2.00" })
  assert.equal(!third.ok && third.failure.code, "operation.running")
  await tick()
  const fourth = client.requestSigned("createPaylink", { amount: "2.00" })
  await tick(STEPS.length)
  assert.ok((await fourth).ok)
})

test("a send to the failing name fails while sending, and moves nothing", async () => {
  const { client, tick, account } = demo()
  const before = client.getState()!.account!
  const reply = client.requestSigned("send", { tag: FAILING_TAG, amount: "3.00" })
  await tick(STEPS.length)
  const answer = await reply
  assert.ok(!answer.ok)
  assert.equal(answer.failure.code, "tx.failed")
  const payment = client.payment.get()
  assert.equal(payment?.step, "failed")
  assert.equal(payment?.step === "failed" && payment.during, "sending")
  assert.deepEqual(paymentNotice(payment, account().activity, false, NOW)?.kind, "failed")
  assert.equal(account().balance, before.balance)
  assert.equal(account().activity, before.activity)
  const next = client.requestSigned("send", { tag: "bo-marsh", amount: "3.00" })
  await tick(STEPS.length)
  assert.ok((await next).ok)
})

test("a paylink answers with a demo link, and Activity lists it unclaimed once it lands", async () => {
  const { client, tick, account } = demo()
  const reply = client.requestSigned("createPaylink", { amount: "20.00", note: "Coffee" })
  await tick(STEPS.length)
  const answer = await reply
  assert.ok(answer.ok)
  assertDemoLink(answer.value.url)
  await tick()
  const [landed] = account().activity!.items
  assert.equal(landed?.kind, "paylink")
  assert.ok(landed?.kind === "paylink" && landed.created && landed.label === "Unclaimed")
  assert.equal(landed?.kind === "paylink" && landed.url, answer.value.url)
  assert.equal(landed?.note, "Coffee")
  assert.equal(client.payment.get(), undefined)
})

test("a demo paylink's cancel answers once it lands, with its money back and the link Cancelled", async () => {
  const { client, tick, account, steps } = demo()
  const before = balanceOf(client.getState())
  const link = account().activity!.items.find((i) => i.kind === "paylink" && i.cancellable)!
  const reply = client.requestSigned("cancelPaylink", { id: link.id })
  await tick(STEPS.length)
  assert.equal(client.payment.get()?.step, "sent")
  await tick()
  assert.ok((await reply).ok)
  assert.deepEqual(steps, [...STEPS.map(([step]) => step), "sent", "settled"])
  assert.equal(balanceOf(client.getState()), before + 20_000_000_000_000_000_000n)
  const cancelled = account().activity!.items.find((i) => i.id === link.id)
  assert.ok(cancelled?.kind === "paylink" && cancelled.label === "Cancelled")
  assert.ok(!cancelled.cancellable && !cancelled.url)
  assert.equal(link.listedOn, "paylinks")
  assert.equal(cancelled.listedOn, undefined, "Paylinks lists it no more, and Activity does")
  const again = await client.requestSigned("cancelPaylink", { id: link.id })
  assert.equal(!again.ok && again.failure.code, "invariant")
})

test("a request link is a fresh demo link each time, for an amount or for any", async () => {
  const { client } = demo()
  const urls = await Promise.all(
    [{ amount: "12.50", note: "Pizza" }, { amount: "" }].map(async (asked) => {
      const reply = await client.request("createRequestLink", asked)
      assert.ok(reply.ok)
      return reply.value.url
    }),
  )
  assert.notEqual(urls[0], urls[1])
  urls.forEach(assertDemoLink)
})

test("a hand-out gives the demo request link as it was made, and only one it made", async () => {
  const { client } = demo()
  const made = await client.request("createRequestLink", { amount: "12.50" })
  assert.ok(made.ok)
  assert.deepEqual(await client.request("shareRequestLink", { id: made.value.id }), {
    ok: true,
    value: { url: made.value.url },
  })
  const unknown = await client.request("shareRequestLink", { id: "demo-request-0" })
  assert.equal(!unknown.ok && unknown.failure.code, "invariant")
})

test("every link the demo shows or makes is a demo link, and no item carries a transaction", async () => {
  const { client, tick, account } = demo()
  const paylink = client.requestSigned("createPaylink", { amount: "4.00" })
  await tick(STEPS.length + 1)
  assert.ok((await paylink).ok)
  const send = client.requestSigned("send", { tag: "cleo-park", amount: "4.00" })
  await tick(STEPS.length + 1)
  assert.ok((await send).ok)
  const items: ActivityItem[] = account().activity!.items
  const links = items.flatMap((item) => (item.kind === "paylink" && item.url ? [item.url] : []))
  assert.ok(links.length >= 2)
  links.forEach(assertDemoLink)
  assert.ok(items.every((item) => !("tx" in item)))
})

test("findTag reads the demo's own list of names", async () => {
  const { client } = demo()
  const found = async (tag: string) => {
    const reply = await client.request("findTag", { tag })
    return reply.ok ? reply.value : reply.failure.code
  }
  assert.deepEqual(await found("@Ada-Lumen"), {
    tag: "ada-lumen",
    payable: true,
    address: PEOPLE[0]!.address,
  })
  assert.deepEqual(await found("kai-rivers.zk.money"), {
    tag: kai.tag,
    payable: true,
    address: kai.address,
  })
  assert.deepEqual(await found("nobody-here"), { tag: "nobody-here", payable: false })
  assert.deepEqual(await found(copy.tag), {
    tag: copy.tag,
    payable: true,
    address: ACCOUNT.address,
  })
  assert.equal(await found("not a name!"), "name.invalid")
})

test("the contact book adds, renames and removes in memory, and transfers stay", async () => {
  const { client, account } = demo()
  const items = account().activity!.items
  assert.deepEqual(await client.request("addContact", { tag: kai.tag, address: kai.address }), {
    ok: true,
    value: "added",
  })
  assert.ok(account().contacts!.all.some((c) => c.tag === kai.tag))
  assert.deepEqual(await client.request("addContact", { tag: kai.tag, address: ACCOUNT.address }), {
    ok: true,
    value: "changed",
  })
  const unknown = await client.request("addContact", { tag: "nobody-here", address: kai.address })
  assert.equal(!unknown.ok && unknown.failure.code, "contact.unregistered")

  await client.request("renameContact", { tag: "bo-marsh", name: "  Bo  " })
  const bo = () => account().contacts!.all.find((c) => c.tag === "bo-marsh")
  assert.equal(bo()?.name, "Bo")
  await client.request("renameContact", { tag: "bo-marsh", name: " " })
  assert.equal(bo()?.name, "bo-marsh")

  await client.request("removeContact", { tag: "bo-marsh" })
  assert.equal(bo(), undefined)
  assert.ok(!account().contacts!.recent.includes("bo-marsh"))
  assert.equal(account().activity!.items, items)
})

test("a withdrawal lists under its wallet's saved name, and renaming the wallet renames its rows", async () => {
  const { client, tick, account } = demo()
  const address = "0x7a3F9c21e84B0d5f6A12c3E9b74D08fA6e21C000"
  const withdraw = async () => {
    const reply = client.requestSigned("withdraw", { amount: "5", address })
    await tick(STEPS.length)
    assert.ok((await reply).ok)
    await tick()
  }
  const titles = () =>
    account()
      .activity!.items.filter((item) => item.kind === "withdrawal")
      .map((item) => item.title)
  await withdraw()
  assert.deepEqual(titles(), [shortAddress(address)])
  await client.request("renameL1Wallet", { address: address.toLowerCase(), name: " Ledger " })
  assert.deepEqual(titles(), ["Ledger"])
  await withdraw()
  assert.deepEqual(titles(), ["Ledger", "Ledger"])
  await client.request("renameL1Wallet", { address, name: " " })
  assert.deepEqual(titles(), [shortAddress(address), shortAddress(address)])
})

test("adding a contact the wallet filed saves them", async () => {
  const { client, account } = demo()
  const filed = account().contacts!.all.find((c) => c.autoAdded)!
  await client.request("addContact", { tag: filed.tag, address: filed.address })
  assert.equal(account().contacts!.all.find((c) => c.tag === filed.tag)?.autoAdded, undefined)
})

test("a chat's open requests are answered in memory: declined, reminded or cancelled", async () => {
  const { client, account } = demo()
  const chat = (tag: string) => account().chats!.byTag[tag]!
  const open = (tag: string) => chat(tag).find((line) => line.request)?.request
  const theirs = open("cleo-park")!
  const ours = open("bo-marsh")!
  assert.deepEqual([theirs.incoming, ours.incoming], [true, false])
  const received = () => account().activity!.received!.map(({ id }) => id)
  assert.deepEqual(received(), [theirs.id])

  assert.deepEqual(await client.request("remindRequest", { id: ours.id }), {
    ok: true,
    value: true,
  })
  assert.equal(open("bo-marsh")?.reminded, true)
  assert.deepEqual(await client.request("declineRequest", { id: ours.id }), {
    ok: true,
    value: false,
  })
  assert.deepEqual(await client.request("cancelRequest", { id: ours.id }), {
    ok: true,
    value: true,
  })
  assert.equal(open("bo-marsh"), undefined)
  assert.ok(!chat("bo-marsh").some((line) => line.id === ours.id))

  assert.deepEqual(await client.request("declineRequest", { id: theirs.id }), {
    ok: true,
    value: true,
  })
  assert.equal(open("cleo-park"), undefined)
  assert.deepEqual(received(), [])
  const declined = chat("cleo-park").find((line) => line.id === theirs.id)
  assert.deepEqual([declined?.struck, declined?.request], [true, undefined])
})

test("an unpaid request link in Activity is cancelled in memory, once", async () => {
  const { client, account } = demo()
  const listed = (id: string) => account().activity!.items.some((item) => item.id === id)
  const { id } = account().activity!.items.find(openRequestLink)!
  assert.deepEqual(await client.request("cancelRequest", { id }), { ok: true, value: true })
  assert.equal(listed(id), false)
  assert.deepEqual(await client.request("cancelRequest", { id }), { ok: true, value: false })
})

test("Notifications lists the open request a contact sent and their reminder, until seen, answered or cleared", async () => {
  const { client, account } = demo()
  const requests = () => account().notifications!.requests
  const [reminder, cleo] = requests()
  assert.deepEqual(
    requests().map(({ tag, amount, reminder, read }) => ({ tag, amount, reminder, read })),
    [
      { tag: "cleo-park", amount: "$18.00", reminder: true, read: false },
      { tag: "cleo-park", amount: "$18.00", reminder: undefined, read: false },
    ],
  )
  assert.equal(reminder?.requestId, cleo?.id)
  await client.request("notificationsAction", { action: "show" })
  await client.request("notificationsAction", { action: "hide" })
  assert.deepEqual(
    requests().map(({ read }) => read),
    [true, true],
  )
  await client.request("notificationsAction", { action: "dismissRequest", id: reminder!.id })
  assert.deepEqual(
    requests().map(({ id }) => id),
    [cleo!.id],
  )
  await client.request("notificationsAction", { action: "dismissRequest", id: cleo!.id })
  assert.deepEqual(requests(), [])

  const next = demo()
  const opened = () => next.account().notifications!.requests
  await next.client.request("notificationsAction", { action: "openRequest", id: cleo!.id })
  assert.deepEqual(
    opened().map(({ read }) => read),
    [true, true],
  )
  await next.client.request("declineRequest", { id: cleo!.id })
  assert.deepEqual(opened(), [])
})

test("a request the user sends shows in their chat, open, on the user's side", async () => {
  const { client, account } = demo()
  const asked = contactRequest({ amount: "12", note: "Dinner on Friday" }, "ada-lumen")!
  assert.equal(afterAsk(await client.request("requestFromContact", asked)), "sent")
  const line = account().chats!.byTag["ada-lumen"]!.at(-1)!
  assert.deepEqual(
    [line.side, line.request?.incoming, line.request?.amount, line.request?.note],
    ["right", false, "12.00", "Dinner on Friday"],
  )
  const nobody = contactRequest({ amount: "12", note: "" }, "nobody-here")!
  assert.deepEqual(afterAsk(await client.request("requestFromContact", nobody)), {
    failure: { code: "contact.unregistered", detail: "nobody in the demo is @nobody-here" },
  })
})

test("a send that pays a contact's request marks it paid", async () => {
  const { client, tick, account } = demo()
  const theirs = account().chats!.byTag["cleo-park"]!.find((line) => line.request)!.request!
  const reply = client.requestSigned("send", {
    tag: "cleo-park",
    amount: theirs.amount,
    requestId: theirs.id,
  })
  await tick(STEPS.length)
  assert.ok((await reply).ok)
  const paid = account().chats!.byTag["cleo-park"]!.find((line) => line.id === theirs.id)
  assert.deepEqual([paid?.settled, paid?.request], [true, undefined])
})

test("Try again on a failed payment of a contact's request pays it, which settles it", async () => {
  const { client, tick, account } = demo()
  const theirs = account().chats!.byTag["cleo-park"]!.find((line) => line.request)!.request!
  // The page's run of a send that paid the request and failed, as the payment notice reads it.
  const failed = paymentOf(
    {
      kind: "send",
      flow: "send",
      amount: theirs.amount,
      tag: "cleo-park",
      requestId: theirs.id,
      startedAt: NOW,
      step: "sending",
      since: NOW,
      failure: { code: "tx.failed" },
    },
    undefined,
    NOW,
    NOW,
  )
  assert.ok(failed?.step === "failed")
  const to = retryOf(failed)
  assert.ok(to?.kind === "tag" && to.request)
  // The send the pay sheet makes as it opens on the request.
  const send = payRequest(
    "send",
    { amount: to.request.amount, note: "", target: "tag", tag: to.tag, requestId: to.request.id },
    { status: "payable", tag: to.tag, typed: to.tag },
    account().balance,
  )
  assert.ok(send?.method === "send")
  const reply = client.requestSigned("send", send.params)
  await tick(STEPS.length)
  assert.ok((await reply).ok)
  const paid = account().chats!.byTag["cleo-park"]!.find((line) => line.id === theirs.id)
  assert.deepEqual([paid?.settled, paid?.request], [true, undefined])
})

test("Scan reads the demo's own links and names, and no other link", async () => {
  const { client } = demo()
  const read = async (text: string) => {
    const reply = await client.request("readScan", { text })
    assert.ok(reply.ok)
    return reply.value
  }
  const own = await client.request("createRequestLink", { amount: "" })
  assert.ok(own.ok)
  assert.deepEqual(await read(own.value.url), { kind: "error", reason: "ownCode" })
  assert.deepEqual(await read("@ada-lumen"), { kind: "contact", id: "ada-lumen" })
  assert.deepEqual(await read(PEOPLE[1]!.address), { kind: "contact", id: "bo-marsh" })
  assert.deepEqual(await read(" kai-rivers "), { kind: "searchTag", tag: "kai-rivers" })
  assert.deepEqual(await read(`@${copy.tag}`), { kind: "error", reason: "ownTag" })
  assert.deepEqual(await read(ACCOUNT.address), { kind: "error", reason: "ownAddress" })
  assert.deepEqual(await read(""), { kind: "error", reason: "empty" })
  const { samples } = copy
  assert.deepEqual(await read(samples.pay), { kind: "pay", tag: "kai-rivers" })
  // The demo holds no Store, so no paylink's or request link's sheet opens in it.
  for (const held of [samples.payAmount, samples.paylink, samples.request])
    assert.deepEqual(await read(held), { kind: "error", reason: "unsupported" }, held)
  assert.equal((await read(samples.connect)).kind, "connect")
  for (const real of [
    "https://zk.money/pay/ada-lumen",
    "https://wallet.zk.money/link#abc",
    "https://paylink.zk.money/link#abc",
    "https://wallet.zk.money/split#abc",
    "https://zk.money/s#abc",
  ]) {
    assert.deepEqual(await read(real), { kind: "error", reason: "unsupported" }, real)
  }
})

test("prefs change in memory, and the state is one object until it changes", async () => {
  const { client } = demo()
  const first = client.getState()
  assert.equal(client.getState(), first)
  await client.request("savePrefs", { hideBalances: true })
  assert.notEqual(client.getState(), first)
  assert.equal(client.getState()?.prefs?.hideBalances, true)
})

test("a sign-in, a sign-out and a passkey are refused, and the phone's account is left alone", async () => {
  const { client } = demo()
  const before = client.getState()
  const replies = await Promise.all([
    client.request("signIn", {
      credentialId: "x",
      authenticatorData: "",
      clientDataJSON: "",
      signature: "",
    }),
    client.request("signInAction", { action: "confirmTag", tag: "x" }),
    client.request("signOut", null),
    client.request("createPasskey", { name: "x" }),
    client.requestCreating("createPasskey", { name: "x" }),
    client.signInWithPasskey(),
    client.signInWithPasskey("credential"),
  ])
  for (const reply of replies) assert.deepEqual(reply, { ok: false, failure: REFUSED })
  assert.equal(client.getState(), before)
  assert.deepEqual(client.getRemembered(), [])
  client.forgetRemembered("credential")
  client.rememberRegistered("maya")
  assert.deepEqual(client.getRemembered(), [])
  assert.equal(client.passkeyDomain, undefined)
  await client.start()
})

test("Report reads Sent in the demo, which sends no report", async () => {
  const { client } = demo()
  const reply = await client.request("sendReport", {
    failure: "r-1",
    title: "Something went wrong.",
  })
  assert.deepEqual(reply, { ok: true, value: true })
  await client.reports.send({ code: "tx.failed", report: "r-2" }, "The payment didn't go through.")
  assert.equal(client.reports.status("r-2"), "sent")
})

test("the demo calls no network while it serves every request", async () => {
  const fetches: unknown[] = []
  const real = globalThis.fetch
  globalThis.fetch = (async (...args: unknown[]) => {
    fetches.push(args)
    throw new Error("no network in the demo")
  }) as typeof fetch
  try {
    const { client, tick } = demo()
    await client.request("findTag", { tag: "kai-rivers" })
    await client.request("readScan", { text: "@kai-rivers" })
    await client.request("createRequestLink", { amount: "1.00" })
    await client.request("blockNumber", null)
    await client.reports.send(
      { code: "tx.failed", report: "r-1" },
      "The payment didn't go through.",
    )
    const paid = client.requestSigned("send", { tag: kai.tag, amount: "1.00" })
    await tick(STEPS.length + 1)
    assert.ok((await paid).ok)
  } finally {
    globalThis.fetch = real
  }
  assert.deepEqual(fetches, [])
})

/** Every file the demo's code reaches, from its own files through each relative import. */
function reached(): Map<string, string> {
  const files = new Map<string, string>()
  const visit = (path: string) => {
    if (files.has(path)) return
    const source = readFileSync(path, "utf8")
    files.set(path, source)
    for (const [, specifier] of source.matchAll(/^(?:import|export)[^"]*?from "([^"]+)"/gm)) {
      if (specifier!.startsWith(".")) visit(resolve(dirname(path), specifier!))
    }
  }
  for (const name of readdirSync(DEMO)) {
    if (name.endsWith(".ts")) visit(join(DEMO, name))
  }
  return files
}

test("nothing the demo reaches imports the native module or a package's code", () => {
  const files = reached()
  assert.ok(files.size >= 4)
  for (const [path, source] of files) {
    const at = relative(LOGIC, path)
    assert.ok(!at.startsWith(".."), `${at} is outside src/logic`)
    for (const line of source.split("\n").filter((l) => /^(import|export)\b.*from "/.test(l))) {
      if (/from "\./.test(line)) continue
      assert.match(line, /^import type /, `${at}: ${line}`)
    }
    for (const statement of source.matchAll(/^import (?!type )[\s\S]*?from "([^"]+)"/gm)) {
      assert.ok(statement[1]!.startsWith("."), `${at} imports ${statement[1]}`)
    }
  }
})

test("no code the demo reaches calls the network, Linking or the phone's storage", () => {
  const forbidden =
    /\bfetch\s*\(|XMLHttpRequest|WebSocket|\bLinking\b|localStorage|AsyncStorage|SecureStore|wallet-engine|\brequire\s*\(|\bimport\s*\(/
  for (const [path, source] of reached()) {
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1")
    assert.doesNotMatch(code, forbidden, relative(LOGIC, path))
  }
})
