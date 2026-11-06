// @vitest-environment node
import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import type { Hex, PublicClient } from "viem"
import { deriveMoveSalts } from "../../src/oxide/oxideAccountKeys"
import { refundableMoveDeposits } from "../../src/oxide/refundableSavingsDeposits"
import type { SourceMoveBurn } from "../../src/oxide/refundableSavingsDeposits"

const held = `0x${"22".repeat(20)}` as const
const main = `0x${"11".repeat(20)}` as const
const owner = AztecAddress.fromStringUnsafe(`0x${"00".repeat(31)}01`)
const masterSecret = new Fr(5n)
const nonce = `0x${"44".repeat(32)}` as Hex
const salt = deriveMoveSalts(masterSecret, nonce).recipient
const commitment = (await computeRecipientCommitment(salt, owner)).toString() as Hex
const burn: SourceMoveBurn = { destination: held, nonce, recipientCommitment: commitment }
const log = (key: string, removed = false) => ({
  args: { key, index: 7n, amount: 40n },
  blockNumber: 1_928n,
  removed,
})

/** A client whose portal logs are `logs`, by the commitment each read asks for. */
const client = (logs: Record<string, ReturnType<typeof log>[]>) =>
  ({
    getContractEvents: async ({ args }: { args: { recipientCommitment: string } }) =>
      logs[args.recipientCommitment] ?? [],
  } as unknown as PublicClient)

const search = (over: Partial<Parameters<typeof refundableMoveDeposits>[0]> = {}) =>
  refundableMoveDeposits({
    publicClient: client({ [commitment]: [log("0x01"), log("0x02", true)] }),
    portal: held,
    recipient: owner.toString(),
    masterSecret,
    burns: [burn],
    fromBlock: 1n,
    head: 100n,
    ...over,
  })

describe("refundableMoveDeposits", () => {
  it("finds a move's deposit into the portal from its burn, salted by the move's nonce", async () => {
    expect(await search()).toEqual([
      {
        messageKey: "0x01",
        messageLeafIndex: "7",
        l1BlockNumber: "1928",
        sharedSecretSalt: salt.toString(),
        amount: "40",
      },
    ])
  })

  it("reads only the burns that deposit into this portal", async () => {
    expect(await search({ portal: main })).toEqual([])
  })

  it("skips and reports a burn whose commitment this account does not reproduce", async () => {
    const unverified: SourceMoveBurn[] = []
    const found = await search({
      masterSecret: new Fr(6n),
      onUnverified: (b) => void unverified.push(b),
    })
    expect(found).toEqual([])
    expect(unverified).toEqual([burn])
  })
})
