import { Fr } from "@aztec-labs/aztec.js/fields"
import type {
  ClaimSponsorContext,
  ContractService,
  ObsidionAccount,
  ObsidionWallet,
  TokenService,
} from "@obsidion/sdk"
import type { Address, Hex, PublicClient } from "viem"
import { describe, expect, it } from "vitest"
import { movesPorts, type MovesPlatform } from "../../../src/core/services/moves/movesPorts"
import { fixed } from "../../../src/engine/service"
import { memoryStore } from "../../../src/engine/store"

const RECOVERY = `0x${"aa".repeat(20)}` as Address
const TARGET = `0x${"7e".repeat(20)}` as Address
const HASH = `0x${"11".repeat(32)}` as Hex
const CALL = { to: `0x${"c0".repeat(20)}` as Address, data: "0x01" as Hex }
const NONE = memoryStore({ records: [], loaded: true, failed: false }).readonly

/** The account's moves over a platform whose channel keeps each send and reports `mined`. */
async function movesOver(mined: boolean) {
  const sent: unknown[] = []
  const platform: MovesPlatform<string> = {
    secretKey: async () => new Fr(1n),
    l1: () => ({} as PublicClient),
    recoverer: async () => ({
      account: RECOVERY,
      secret: new Fr(1n),
      signAccount: async (account, digest) => `${account}${digest.slice(2)}` as Hex,
    }),
    l1Exit: async (title, paid, watch) => ({
      sendTransaction: async (to, data) => {
        sent.push({ title, paid, watch, to, data })
        return HASH
      },
      waitForReceipt: async () => mined,
    }),
    sponsoring: () => ({
      sponsor: async () => ({} as ClaimSponsorContext),
      sponsorMined: () => undefined,
    }),
    assertWithinLimit: () => undefined,
    copy: {
      summary: () => "summary",
      savings: "savings",
      main: "main",
      recover: { title: "recover", label: "recovered" },
      run: { title: "run", label: "escrow" },
    },
  }
  const account = {
    getAddress: () => "account",
    getCompleteAddress: () => "account",
  } as unknown as ObsidionAccount
  const session = {
    wallet: fixed("wallet", {} as ObsidionWallet),
    account: fixed("account", account),
    token: fixed("token", {} as TokenService),
    contractService: fixed("contractService", {} as ContractService),
    moves: { view: NONE },
    balances: NONE,
    sighted: memoryStore(false).readonly,
    page: {
      config: { holdings: undefined, network: "sandbox", l1ChainId: 1 },
      chain: {
        holdings: { read: async () => ({ holdings: [], rejected: [] }) },
        oxideTuple: { read: async () => ({ portal: TARGET }) },
      },
    },
    platform,
  } as unknown as Parameters<typeof movesPorts<string>>[0]
  const ports = await movesPorts(session).ready()
  return { moves: ports.account, sent }
}

describe("movesPorts", () => {
  it("recovers as the platform's account and sends each L1 call on its channel, in its words", async () => {
    const { moves, sent } = await movesOver(true)
    expect(moves.recoveryAccount).toBe(RECOVERY)
    expect(await moves.recovery.sign("0x22")).toBe(`${RECOVERY}22`)
    expect(await moves.recovery.send(CALL, TARGET, "watch")).toBe(HASH)
    expect(await moves.runRoute(CALL, TARGET)).toBe(HASH)
    expect(sent).toEqual([
      { title: "recover", paid: { label: "recovered", address: TARGET }, watch: "watch", ...CALL },
      { title: "run", paid: { label: "escrow", address: TARGET }, watch: undefined, ...CALL },
    ])
  })

  it("fails a send whose call reverted", async () => {
    const { moves } = await movesOver(false)
    await expect(moves.runRoute(CALL, TARGET)).rejects.toMatchObject({ code: "tx.failed" })
  })
})
