import assert from "node:assert/strict"
import { test } from "node:test"
import { answerWalletRequest } from "../../../src/logic/l1Wallet/walletRequest.ts"

const body = JSON.stringify({ method: "eth_chainId" })

test("gives the page the wallet's result", async () => {
  const provider = { request: async () => "0x1" }
  assert.deepEqual(JSON.parse(await answerWalletRequest(provider, body)), { result: "0x1" })
})

test("gives the page the wallet's refusal with its code", async () => {
  const refusal = Object.assign(new Error("User rejected"), { code: 4001 })
  const provider = { request: () => Promise.reject(refusal) }
  assert.deepEqual(JSON.parse(await answerWalletRequest(provider, body)), {
    error: { code: 4001, message: "User rejected" },
  })
})

test("says no wallet is connected when no wallet is connected", async () => {
  const { error } = JSON.parse(await answerWalletRequest(undefined, body))
  assert.equal(error.code, 4900)
})
