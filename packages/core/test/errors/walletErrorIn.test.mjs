// A wallet error a client wrapped still names the failure; the real wrappers are tested where the
// clients live (front-core's and sdk's OHTTP tests).
import assert from "node:assert/strict"
import { test } from "node:test"
import { WalletError, toFailure } from "../../dist/errors/index.js"

const inner = new WalletError("ohttp.relayUnreachable", "relay answered 503")
const loop = new Error("loop")
loop.cause = loop

const cases = [
  ["the error itself", inner, "ohttp.relayUnreachable"],
  [
    "a cause chain",
    new Error("outer", { cause: new Error("mid", { cause: inner }) }),
    "ohttp.relayUnreachable",
  ],
  [
    "a cause object's data",
    new Error("rpc", { cause: { code: -32000, data: inner } }),
    "ohttp.relayUnreachable",
  ],
  [
    "a wallet error wrapping another",
    new WalletError("deposit.broadcastFailed", "send", { cause: inner }),
    "deposit.broadcastFailed",
  ],
  ["no wallet error", new Error("plain", { cause: { data: "text" } }), "unknown"],
  ["a cause cycle", loop, "unknown"],
  ["a string", "boom", "unknown"],
]

for (const [name, error, code] of cases) {
  test(`toFailure of ${name} is ${code}`, () => {
    assert.equal(toFailure(error).code, code)
  })
}
