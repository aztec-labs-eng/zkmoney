import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Hex } from "viem"
import {
  PendingRegistrationStore,
  SIPADepositStore,
  type PendingRegistrationRecord,
} from "@obsidion/front-core"
import { saveWalletIdentity } from "../src/features/identity/walletIdentity"
import { openRegistration } from "../src/features/onboarding/openRegistration"
import { getPendingStore } from "../src/features/onboarding/webRegistration"

vi.mock("../src/config/env", () => ({
  getConfig: () => ({ network: "sandbox", l1ChainId: 31337 }),
}))

const ACCOUNT = "0x00000000000000000000000000000000000000f1"
const L2 = `0x${"22".repeat(32)}` as Hex
const NOW = 1_800_000_000_000

const record = (over: Partial<PendingRegistrationRecord> = {}): PendingRegistrationRecord => ({
  account: ACCOUNT,
  tag: "taga",
  nameHash: `0x${"11".repeat(32)}`,
  l2Address: L2,
  l1ChainId: 31337,
  sipaAddress: "0x00000000000000000000000000000000000000c3",
  depositToken: "0x00000000000000000000000000000000000000d4",
  broadcast: true,
  phase: "awaiting_deposit",
  retries: 0,
  startTime: NOW - 1000,
  ...over,
})

beforeEach(async () => {
  ;(PendingRegistrationStore as unknown as { instance: unknown }).instance = null
  ;(SIPADepositStore as unknown as { instance: unknown }).instance = null
  localStorage.clear()
  await getPendingStore().load()
})

describe("openRegistration", () => {
  it("speaks only for the tag the active wallet still presents as pending", async () => {
    await getPendingStore().upsert(ACCOUNT, {}, record())
    expect(openRegistration()).toBeNull()
    saveWalletIdentity({
      handle: "taga",
      address: `0x${"33".repeat(32)}`,
      claimedAt: 1,
      pending: true,
    })
    expect(openRegistration()).toBeNull()
    saveWalletIdentity({ handle: "taga", address: L2, claimedAt: 1, pending: false })
    expect(openRegistration()).toBeNull()
    saveWalletIdentity({ handle: "taga", address: L2, claimedAt: 1, pending: true })
    expect(openRegistration()?.stage).toBe("reserved")
  })

  it("reads funds the record stamped as received", async () => {
    saveWalletIdentity({ handle: "taga", address: L2, claimedAt: 1, pending: true })
    await getPendingStore().upsert(ACCOUNT, {}, record({ phase: "funded", fundedAt: NOW - 10 }))
    expect(openRegistration()?.stage).toBe("received")
  })
})
