/**
 * The allowance split reads the payer's notes and the broadcasts of every account that spent them:
 * the payer's own before a rotation, the acting account's after it.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ClaimFpcAllowance } from "@obsidion/sdk"
import { readAllowanceUsage } from "../../../src/flows/broadcasts/readAllowanceUsage"

const readClaimFpcAllowanceNotes = vi.fn()
const broadcastTxHashes = vi.fn()
const reads = { readClaimFpcAllowanceNotes, broadcastTxHashes }

const AZTEC = 10n ** 18n
const DAILY = 500n * AZTEC
const session = {}
const acting = AztecAddress.fromNumberUnsafe(0x11)
const payer = AztecAddress.fromNumberUnsafe(0x22)
const deps = () =>
  ({
    session,
    wallet: {},
    account: { getAddress: () => acting },
    contractService: { getArtifactForContract: async () => ({}) },
  } as never)
const note = (available: bigint, txHash: string, blockNumber = 10) => ({
  available,
  txHash,
  blockNumber,
  refilledAt: 1n,
})
const read = (payerAddress: AztecAddress, allowance: Partial<ClaimFpcAllowance> = {}) => ({
  fpcAddress: AztecAddress.fromNumberUnsafe(0x33).toString(),
  railId: 1,
  payer: payerAddress.toString(),
  allowance: {
    subscribed: true,
    spendable: 440n * AZTEC,
    allowance: DAILY,
    refillPeriod: 86_400,
    ...allowance,
  },
})

describe("readAllowanceUsage", () => {
  beforeEach(() => vi.resetAllMocks())

  it("reads the broadcasts of the one account that pays and acts", async () => {
    readClaimFpcAllowanceNotes.mockResolvedValueOnce([
      note(470n * AZTEC, "0xa"),
      note(455n * AZTEC, "0xb"),
    ])
    broadcastTxHashes.mockResolvedValueOnce(new Set(["0xb"]))
    const held = read(acting, { spendable: 455n * AZTEC })
    expect(await readAllowanceUsage(deps(), held, reads)).toEqual({
      yours: 30n * AZTEC,
      depositAddresses: 15n * AZTEC,
    })
    expect(broadcastTxHashes).toHaveBeenCalledTimes(1)
    expect(broadcastTxHashes).toHaveBeenCalledWith(session, {}, acting, 10)
  })

  it("counts the payer's broadcasts from before a rotation beside the acting account's", async () => {
    readClaimFpcAllowanceNotes.mockResolvedValueOnce([
      note(490n * AZTEC, "0xa", 5),
      note(470n * AZTEC, "0xb"),
      note(440n * AZTEC, "0xc"),
    ])
    broadcastTxHashes.mockImplementation(
      async (_session: unknown, _wallet: unknown, account: AztecAddress) =>
        account.equals(payer) ? new Set(["0xa"]) : new Set(["0xc"]),
    )
    expect(await readAllowanceUsage(deps(), read(payer), reads)).toEqual({
      yours: 20n * AZTEC,
      depositAddresses: 40n * AZTEC,
    })
    expect(broadcastTxHashes).toHaveBeenCalledTimes(2)
    expect(broadcastTxHashes).toHaveBeenCalledWith(session, {}, payer, 5)
    expect(broadcastTxHashes).toHaveBeenCalledWith(session, {}, acting, 5)
  })

  it("shows a full allowance as unspent, though its notes hold the spends before the refill", async () => {
    readClaimFpcAllowanceNotes.mockResolvedValue([note(470n * AZTEC, "0xa")])
    broadcastTxHashes.mockResolvedValue(new Set())
    const refillDue = read(acting, { spendable: DAILY })
    expect(await readAllowanceUsage(deps(), refillDue, reads)).toEqual({
      yours: 0n,
      depositAddresses: 0n,
    })
  })

  it("has no split while the account holds no note", async () => {
    readClaimFpcAllowanceNotes.mockResolvedValueOnce([])
    const unopened = read(acting, { subscribed: false, spendable: 0n })
    expect(await readAllowanceUsage(deps(), unopened, reads)).toBeUndefined()
  })
})
