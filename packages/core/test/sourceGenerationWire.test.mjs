import assert from "node:assert/strict"
import { test } from "node:test"
import {
  SOURCE_GENERATION_PROTOCOL,
  connectSourceGeneration,
  serveSourceGeneration,
} from "../dist/types/index.js"

/** A served module and the page's proxy of it, over one channel. */
async function connect(module) {
  const { port1, port2 } = new MessageChannel()
  port1.start()
  port2.start()
  const page = connectSourceGeneration(port1)
  serveSourceGeneration(port2, module)
  const proxy = await page
  return { proxy, close: () => (port1.close(), port2.close()) }
}

const runtime = {
  identity: "0xidentity",
  validate: async () => {},
  candidates: async () => ({ maxNotesPerBatch: 4, maxBatchAmount: "10", candidates: [] }),
  build: async (selection, recipient, tip) => ({
    amount: "7",
    operation: { target: recipient, payoutToken: tip, calldata: selection.ids.join() },
  }),
  refunded: async () => {
    throw new Error("the node is down")
  },
}

function fakeModule(seen) {
  return {
    protocol: SOURCE_GENERATION_PROTOCOL,
    aztecVersion: "5.2.0",
    accountAddress: async ({ secretKey }) => `address-of-${secretKey}`,
    open: async (params) => {
      seen.signature = await params.account.passkey.sign(new Uint8Array([1, 2, 3]))
      return {
        address: "0xv5",
        balance: async ({ tuple }) => `${tuple.portal}:42`,
        sipaEvents: async () => [],
        frozenSummary: async ({ depositDescriptors }) => ({
          notes: "0",
          deposits: (await depositDescriptors()).length,
          waiting: 0,
        }),
        refundRuntime: async ({ depositDescriptors }) => {
          seen.descriptors = await depositDescriptors({ fresh: true })
          return runtime
        },
      }
    },
  }
}

test("the page calls the module, its session and its refund runtime in the worker", async () => {
  const seen = {}
  const { proxy, close } = await connect(fakeModule(seen))
  assert.equal(proxy.protocol, SOURCE_GENERATION_PROTOCOL)
  assert.equal(proxy.aztecVersion, "5.2.0")
  assert.equal(await proxy.accountAddress({ secretKey: "0x01" }), "address-of-0x01")

  const session = await proxy.open({
    account: {
      secretKey: "0x01",
      passkey: {
        publicKey: { x: "0x", y: "0x" },
        sign: async (challenge) => ({
          authenticatorData: new Uint8Array([...challenge, 9]),
          clientDataJSON: new Uint8Array(),
          signature: new Uint8Array([7]),
        }),
      },
    },
  })
  // The page signs, and the worker gets the raw bytes back.
  assert.deepEqual(seen.signature.authenticatorData, new Uint8Array([1, 2, 3, 9]))
  assert.equal(session.address, "0xv5")
  assert.equal(await session.balance({ tuple: { portal: "0xp" } }), "0xp:42")
  assert.deepEqual(
    await session.frozenSummary({ tuple: {}, depositDescriptors: async () => [{}, {}] }),
    { notes: "0", deposits: 2, waiting: 0 },
  )

  const refunds = await session.refundRuntime({
    tuple: {},
    tipRecipient: "0xexecutor",
    depositDescriptors: async ({ fresh }) => [{ fresh }],
  })
  assert.deepEqual(seen.descriptors, [{ fresh: true }])
  assert.equal(refunds.identity, "0xidentity")
  assert.deepEqual(await refunds.build({ kind: "deposit", ids: ["a", "b"] }, "0xme", "5"), {
    amount: "7",
    operation: { target: "0xme", payoutToken: "5", calldata: "a,b" },
  })
  await assert.rejects(refunds.refunded(["a"]), /the node is down/)
  close()
})

test("the worker refuses a method its object does not answer", async () => {
  const { port1, port2 } = new MessageChannel()
  port1.start()
  port2.start()
  serveSourceGeneration(port2, fakeModule({}))
  const reply = new Promise((resolve) =>
    port1.addEventListener("message", ({ data }) => data.type === "result" && resolve(data)),
  )
  port1.postMessage({
    v: SOURCE_GENERATION_PROTOCOL,
    type: "call",
    id: 1,
    handle: 0,
    method: "constructor",
    args: [],
  })
  assert.deepEqual(await reply, {
    v: SOURCE_GENERATION_PROTOCOL,
    type: "result",
    id: 1,
    ok: false,
    error: "No method constructor on handle 0",
  })
  port1.close()
  port2.close()
})

test("the page refuses a worker of another protocol", async () => {
  const { port1, port2 } = new MessageChannel()
  port1.start()
  const page = connectSourceGeneration(port1)
  port2.postMessage({ v: 1, type: "ready", fields: { protocol: 1, aztecVersion: "5.2.0" } })
  await assert.rejects(page, /speaks protocol 1, not 2/)
  port1.close()
  port2.close()
})
