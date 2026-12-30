import type { EngineContacts, HeldWork } from "@obsidion/mobile-engine/protocol"
import assert from "node:assert/strict"
import { test } from "node:test"
import type { WalletState } from "../../../src/logic/engineClient/engineClient.ts"
import { held } from "../../../src/logic/engineClient/heldStore.ts"
import {
  followLiveNotificationCopy,
  followWorkTitle,
  heldPayment,
  liveNotificationCopy,
} from "../../../src/logic/payment/liveNotificationCopy.ts"
import type { EnginePayment } from "../../../src/logic/payment/payment.ts"

const NOW = 1_800_000_000_000
const HASH = "0x0e"
const SEND = { kind: "send", amount: "25.00", tag: "leo", since: NOW - 1_000 } as const
const LINK = { kind: "createPaylink", amount: "25.00", since: NOW - 1_000 } as const
const WITHDRAW = {
  kind: "withdraw",
  amount: "25.00",
  address: "0x1234567890abcdef1234567890abcdef12345678",
  since: NOW - 1_000,
} as const
const at = (step: EnginePayment["step"], more: object = {}, about: object = SEND) =>
  ({ ...about, step, ...more } as EnginePayment)
const SENT = at("sent", { txHash: HASH })
const MINED = at("settled", { txHash: HASH, inBlock: true })
const GAVE_UP = at("settled", { txHash: HASH, inBlock: false })
const failed = (during: string, about: object = SEND) =>
  at("failed", { during, failure: { code: "tx.failed" } }, about)

test("the Live Activity names a send's or a withdrawal's amount and payee, other work alone, and the step", () => {
  const cases: [EnginePayment, string, string, number][] = [
    [at("preparing"), "Sending $25.00 to @leo", "Getting your payment ready…", 0],
    [
      at("preparing", { waitsForLast: true }),
      "Sending $25.00 to @leo",
      "Waiting for your last payment to land…",
      0,
    ],
    [at("passkey"), "Sending $25.00 to @leo", "Confirm with your passkey", 0],
    [at("passkey", { phoneKey: "faceID" }), "Sending $25.00 to @leo", "Confirm with Face ID", 0],
    [at("proving"), "Sending $25.00 to @leo", "Making your payment private…", 0],
    [at("sending"), "Sending $25.00 to @leo", "Sending to the network…", 1],
    [at("proving", {}, LINK), "Creating a $25.00 paylink", "Making your payment private…", 0],
    [
      at("sending", {}, WITHDRAW),
      "Withdrawing $25.00 to 0x1234…5678",
      "Sending to the network…",
      1,
    ],
    [
      at("sending", {}, { ...WITHDRAW, address: undefined }),
      "Withdrawing money",
      "Sending to the network…",
      1,
    ],
    [
      at("passkey", {}, { ...SEND, kind: "claimPaylink" }),
      "Claiming a paylink",
      "Confirm with your passkey",
      0,
    ],
    [
      at("proving", {}, { ...SEND, kind: "cancelPaylink" }),
      "Canceling a paylink",
      "Making your payment private…",
      0,
    ],
    [
      at("proving", {}, { kind: "moveSavings", amount: "25.00", move: "in", since: NOW }),
      "Adding to Savings",
      "Making your payment private…",
      0,
    ],
    [
      at("passkey", {}, { kind: "moveSavings", amount: "25.00", move: "out", since: NOW }),
      "Moving to Wallet",
      "Confirm with your passkey",
      0,
    ],
    [
      at("passkey", {}, { kind: "moveSavings", amount: "25.00", since: NOW }),
      "Moving money",
      "Confirm with your passkey",
      0,
    ],
  ]
  for (const [payment, title, subtitle, done] of cases)
    assert.deepEqual(
      liveNotificationCopy(payment),
      { title, subtitle, kind: payment.kind, done, total: 2, stalled: "Open zk.money to finish" },
      `${payment.kind} ${payment.step}`,
    )
})

test("the Live Activity names a withdrawal's saved wallet, as the payment notice does", () => {
  const savings = [{ address: WITHDRAW.address.toUpperCase().replace("0X", "0x"), name: "Savings" }]
  assert.equal(
    liveNotificationCopy(at("proving", {}, WITHDRAW), savings)?.title,
    "Withdrawing $25.00 to Savings",
  )
})

test("the Live Activity hears the payment sent once the node has it, or failed where it failed", () => {
  assert.equal(liveNotificationCopy(undefined), undefined)
  for (const payment of [SENT, MINED, GAVE_UP])
    assert.deepEqual(
      liveNotificationCopy(payment),
      {
        title: "Sending $25.00 to @leo",
        subtitle: "Sent",
        kind: "send",
        done: 2,
        total: 2,
        outcome: "sent",
        stalled: "Open zk.money to finish",
      },
      payment.step,
    )
  assert.deepEqual(liveNotificationCopy(failed("proving")), {
    title: "Sending $25.00 to @leo",
    subtitle: "Failed",
    kind: "send",
    done: 0,
    total: 2,
    outcome: "failed",
    stalled: "Open zk.money to finish",
  })
  assert.equal(liveNotificationCopy(failed("sent"))?.outcome, "failed")
})

test("the Live Activity hears each new step once, the outcome once, and null once the payment goes", () => {
  const payment = held<EnginePayment | undefined>(undefined)
  const told: unknown[] = []
  const contacts = held<EngineContacts | undefined>(undefined)
  const stop = followLiveNotificationCopy(payment, contacts, (words) =>
    told.push(words ? words.outcome ?? words.subtitle : null),
  )
  assert.deepEqual(told, [])
  payment.set(at("preparing"))
  payment.set(at("preparing", { since: NOW }))
  payment.set(at("passkey"))
  payment.set(at("proving"))
  payment.set(SENT)
  payment.set(MINED)
  payment.set(undefined)
  stop()
  payment.set(at("preparing"))
  assert.deepEqual(told, [
    "Getting your payment ready…",
    "Confirm with your passkey",
    "Making your payment private…",
    "sent",
    null,
  ])
})

test("the Live Activity says a payment is sent only once the page gives its background time back", () => {
  const uploading = ["Making your payment private…", "Sending to the network…"]
  const cases: [string, EnginePayment, string, boolean][] = [
    ["taken by the node", SENT, "sent", false],
    ["in a block before the page heard the node's answer", MINED, "sent", true],
    ["refused by the node", failed("sent"), "failed", true],
  ]
  for (const [name, ended, outcome, atOnce] of cases) {
    const payment = held<EnginePayment | undefined>(undefined)
    const state = held<WalletState | undefined>(undefined)
    const busy = (...work: HeldWork[]) =>
      state.set({ ...(work.length > 0 && { busy: { work } }) } as WalletState)
    const contacts = held<EngineContacts | undefined>(undefined)
    const told: unknown[] = []
    const engine = { getState: state.get, subscribe: state.subscribe, payment }
    const stop = followLiveNotificationCopy(heldPayment(engine), contacts, (words) =>
      told.push(words && (words.outcome ?? words.subtitle)),
    )
    busy("send")
    payment.set(at("proving"))
    payment.set(at("sending"))
    // The Operation holds the hash, and the page uploads the transaction.
    payment.set(SENT)
    payment.set(at("settled", { txHash: HASH, inBlock: false }))
    // The time the phone gives runs out, and the page goes on once the app is back.
    state.set({ busy: { work: ["send"], interrupted: true } } as WalletState)
    assert.deepEqual(told, uploading, name)
    payment.set(ended)
    assert.deepEqual(told, atOnce ? [...uploading, outcome] : uploading, name)
    // Other work the page still holds time for is not the payment's.
    busy("depositAddress")
    stop()
    assert.deepEqual(told, [...uploading, outcome], name)
  }
})

test("Android's notification names a deposit address's announcement while it runs, and no other work", () => {
  const state = held<WalletState | undefined>(undefined)
  const run = (...work: HeldWork[]) =>
    state.set({ ...(work.length > 0 && { busy: { work } }) } as WalletState)
  const told: (string | null)[] = []
  const stop = followWorkTitle({ getState: state.get, subscribe: state.subscribe }, (title) =>
    told.push(title),
  )
  run("shareRequestLink")
  run("send")
  assert.deepEqual(told, [])
  run("send", "depositAddress")
  assert.deepEqual(told, ["Creating your deposit address"])
  run("depositAddress")
  run()
  run("depositAddress")
  state.set(undefined)
  assert.deepEqual(told, [
    "Creating your deposit address",
    null,
    "Creating your deposit address",
    null,
  ])
  stop()
  run("depositAddress")
  assert.equal(told.length, 4)
})
