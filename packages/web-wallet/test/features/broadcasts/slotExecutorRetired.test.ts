/** A deposit address's broadcast carries a sweep only for funds the address holds. */
import { afterEach, describe, expect, it } from "vitest"
import type { Address } from "viem"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { BroadcastJobOf, SipaDepositFields } from "@obsidion/front-core"
import { buildDepositIntent, type ObsidionWallet } from "@obsidion/sdk"
import { slotExecutor } from "@obsidion/wallet-features/flows/broadcasts/slotExecutor"
import { assignReads } from "../../support/fakeReads"
import { closeTestSession } from "../../support/page"
import { openTestSession } from "../../support/session"
import { seedSipaDeposit } from "../../support/sipaDeposits"
import { TWO_KEY, testRotations } from "../../support/backupAdd"

const TUPLE = {
  portal: "0x00000000000000000000000000000000000000a0",
  token: "0x00000000000000000000000000000000000000d4",
  depositSubsidy: "0x000000000000000000000000000000000000005b",
  sipaFactory: "0x00000000000000000000000000000000000000fa",
  l2Token: `0x${"01".repeat(32)}`,
  rollupVersion: "1",
} as OxideEnvTuple
const ADDRESS = `0x${"e1".repeat(20)}` as Address
const IMPLEMENTATION = `0x${"1c".repeat(20)}` as Address
const RECIPIENT_HASH = `0x${"02".repeat(32)}` as const
/** What the token read fails with: the broadcast got as far as building its calls. */
const BUILDING = new Error("building")

const WALLET = { networkId: "0xnet" } as ObsidionWallet
const job = {
  address: ADDRESS,
  kind: "deposit",
  source: { type: "slot" },
} as BroadcastJobOf<"slot">

/** The session owing the broadcast of a recorded address that holds `balance` of its token. */
async function owing(balance: bigint) {
  const session = openTestSession({
    primed: { tuple: TUPLE },
    sipaKeys: { recipient: AztecAddress.fromStringUnsafe(TWO_KEY), account: {} },
    backupRotations: testRotations(),
    contractService: {
      getArtifactForContract: async () => {
        throw BUILDING
      },
    },
    sponsors: { context: async () => ({} as never) },
  })
  assignReads(session.page.chain, {
    l1Client: () => ({
      getCode: async () => undefined,
      // The factory predicts the record's address; every other read is a balance.
      readContract: async ({ functionName }: { functionName: string }) =>
        functionName === "balanceOf" ? balance : ADDRESS,
    }),
  })
  await seedSipaDeposit({
    sipaAddress: ADDRESS,
    phase: "sweeping",
    recipientL2Address: TWO_KEY,
    messageSecret: `0x0${"5a".repeat(31)}a`,
    recipientHash: RECIPIENT_HASH,
    recoveryAddress: "",
    l1ChainId: 31337,
    networkId: "0xnet",
    tokenAddress: TUPLE.portal,
    amountAtomic: "5000000000000000000",
    tokenSymbol: "DAI",
    startTime: 1,
    origin: {
      protocol: "legacy-eoa",
      sipaFactory: TUPLE.sipaFactory as Address,
      implementation: IMPLEMENTATION,
      intentHash: buildDepositIntent({
        implementation: IMPLEMENTATION,
        recipientCommitment: RECIPIENT_HASH,
      }).intentHash,
      resweepable: true,
      rollupVersion: "1",
      recoveryAddress: `0x${"4e".repeat(20)}`,
    },
  } as SipaDepositFields)
  return slotExecutor(WALLET, session).send(job, { onTxHash: async () => {} })
}

afterEach(closeTestSession)

describe("a deposit address's send", () => {
  it("builds the broadcast while the address holds its token", async () => {
    await expect(owing(5n)).rejects.toBe(BUILDING)
  })

  it("retires an address whose funds left, building nothing", async () => {
    await expect(owing(0n)).rejects.toMatchObject({ code: "deposit.addressRetired" })
  })
})
