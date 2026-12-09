import { describe, expect, it } from "vitest"
import { encodeAbiParameters, encodeEventTopics, type Hex, type Log } from "viem"
import {
  assertFundableChain,
  aztecAmount,
  depositForSponsor,
  parseRelayDeposit,
  relayVaultFundingAbi,
  type DepositClient,
} from "../src/relay/fundRelaySponsor.js"

const VAULT = `0x${"2b".repeat(20)}` as Hex
const TOKEN = `0x${"7a".repeat(20)}` as Hex
const LEDGER = `0x${"1a".repeat(32)}` as Hex
const SPONSOR = `0x${"0c".repeat(32)}` as Hex
const MESSAGE = `0x${"ee".repeat(32)}` as Hex
const OWNER = `0x${"11".repeat(20)}` as Hex

function credited(app: Hex, amount: bigint, address: Hex = VAULT): Log {
  return {
    address,
    topics: encodeEventTopics({ abi: relayVaultFundingAbi, eventName: "Credited", args: { app } }),
    data: encodeAbiParameters(
      [{ type: "uint256" }, { type: "bytes32" }, { type: "uint256" }],
      [amount, MESSAGE, 10880n],
    ),
  } as unknown as Log
}

/** An L1 with one vault and its token. It records the transactions it is sent. */
function l1(state: { balance: bigint; ledger?: Hex; logs?: Log[]; status?: string }) {
  const sent: { functionName: string; args: unknown[] }[] = []
  const client: DepositClient = {
    account: { address: OWNER },
    readContract: async (call) => {
      const { functionName } = call as { functionName: string }
      if (functionName === "AZTEC") return TOKEN
      if (functionName === "LEDGER") return state.ledger ?? LEDGER
      return state.balance
    },
    writeContract: async (call) => {
      sent.push(call as { functionName: string; args: unknown[] })
      return `0x${String(sent.length).padStart(64, "0")}`
    },
    waitForTransactionReceipt: async ({ hash }) => ({
      status: state.status ?? "success",
      transactionHash: hash,
      logs: state.logs ?? [],
    }),
  }
  return { client, sent }
}

const args = { vault: VAULT, ledger: LEDGER, sponsor: SPONSOR, amount: 400n }

describe("assertFundableChain", () => {
  it.each([
    [11155111, false],
    [31337, false],
    [1, true],
  ])("lets chain %i through with allow-mainnet %s", (chainId, allow) => {
    expect(() => assertFundableChain(chainId, allow)).not.toThrow()
  })

  it("refuses mainnet without the flag", () => {
    expect(() => assertFundableChain(1, false)).toThrow("--allow-mainnet")
  })
})

describe("aztecAmount", () => {
  it("reads whole AZTEC as wei", () => {
    expect(aztecAmount("400")).toBe(400n * 10n ** 18n)
  })

  it.each([undefined, "0", "1.5", "-1", "1e3"])("refuses %s", (value) => {
    expect(() => aztecAmount(value)).toThrow("--amount")
  })
})

describe("depositForSponsor", () => {
  it("approves the vault, deposits for the sponsor and returns the credit message", async () => {
    const other = `0x${"0d".repeat(32)}` as Hex
    const { client, sent } = l1({
      balance: 400n,
      logs: [credited(other, 1n), credited(SPONSOR, 400n, TOKEN), credited(SPONSOR, 400n)],
    })
    const deposit = await depositForSponsor(client, args)
    expect(sent.map(({ functionName, args }) => [functionName, args])).toEqual([
      ["approve", [VAULT, 400n]],
      ["deposit", [SPONSOR, 400n]],
    ])
    expect(deposit).toEqual({
      txHash: `0x${"2".padStart(64, "0")}`,
      amount: "400",
      messageHash: MESSAGE,
      messageIndex: "10880",
    })
    expect(parseRelayDeposit(JSON.stringify(deposit))).toEqual(deposit)
  })

  it.each([
    [{ balance: 400n, ledger: `0x${"99".repeat(32)}` as Hex }, "is paired with ledger"],
    [{ balance: 399n }, "below 400"],
    [{ balance: 400n, status: "reverted" }, "failed"],
    [{ balance: 400n, logs: [] }, "credited the sponsor 0 times"],
  ])("sends nothing more when the L1 has %o", async (state, message) => {
    const { client, sent } = l1(state)
    await expect(depositForSponsor(client, args)).rejects.toThrow(message)
    expect(sent.filter((call) => call.functionName === "deposit").length).toBe(
      message.startsWith("credited") ? 1 : 0,
    )
  })
})

describe("parseRelayDeposit", () => {
  it("refuses a deposit without its message", () => {
    expect(() => parseRelayDeposit('{"amount":"1","messageIndex":"2"}')).toThrow("messageHash")
  })
})
