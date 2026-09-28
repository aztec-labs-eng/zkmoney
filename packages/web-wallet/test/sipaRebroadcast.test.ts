/**
 * A re-send after a reorg spends the account's one SubscriptionNote, so it must hold while anything
 * else could be spending it, and must only ever send the address the record was derived for.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import { SIPADepositStore } from "@obsidion/front-core"
import { getConfig } from "../src/config/env"
import { getSipaDepositGateway, writeCachedSipa } from "../src/features/deposit/sipaGateway"
import { saveWalletIdentity } from "../src/features/identity/walletIdentity"
import { forgetSubscriptions } from "../src/features/onboarding/claimSponsorship"
import { runUserFlow } from "../src/features/provingGate"
import { webStorage } from "../src/platform/storage/WebStorageAdapter"
import { seedBootConfig } from "./seedBootConfig"

const FACTORY = `0x${"fa".repeat(20)}` as Address
const PORTAL = `0x${"0e".repeat(20)}` as Address
const ACCOUNT = `0x${"ac".repeat(32)}`
const SIPA = `0x${"ab".repeat(20)}` as Address
const DROPPED = `0x${"11".repeat(32)}`

vi.mock("../src/config/oxideTuple", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/oxideTuple")>()),
  getOxideTuple: async () => ({ sipaFactory: FACTORY, portal: PORTAL }),
}))
vi.mock("../src/features/onboarding/claimSponsorship", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/onboarding/claimSponsorship")>()),
  forgetSubscriptions: vi.fn(),
}))

let receiptStatus = "pending"
const wallet = { node: { getTxReceipt: async () => ({ status: receiptStatus }) } } as never

async function seedRecord(sipaFactory: Address = FACTORY) {
  await SIPADepositStore.get(webStorage).upsert(
    SIPA,
    {
      phase: "broadcast",
      broadcastTx: { txHash: DROPPED, day: 20000, nonce: 7 },
      origin: { sipaFactory } as never,
    },
    {
      recipientL2Address: ACCOUNT,
      messageSecret: "0x1",
      recipientHash: "0x2",
      recoveryAddress: "0x3",
      l1ChainId: 1,
      amount: "0",
      tokenSymbol: "DAI",
      startTime: 1,
    },
  )
}

function spyPublish() {
  const gateway = getSipaDepositGateway()
  return vi
    .spyOn(gateway as never as { publish: () => Promise<void> }, "publish")
    .mockResolvedValue()
}

describe("rebroadcast", () => {
  beforeAll(seedBootConfig)

  beforeEach(async () => {
    localStorage.clear()
    await SIPADepositStore.get(webStorage).remove(SIPA)
    vi.mocked(forgetSubscriptions).mockClear()
    await saveWalletIdentity({ address: ACCOUNT, handle: "alice", claimedAt: 1 })
  })

  it("re-sends the record's own (day, nonce), re-reading the subscription first", async () => {
    await seedRecord()
    const publish = spyPublish()

    await getSipaDepositGateway().rebroadcast(wallet, {} as never, SIPA)

    expect(publish).toHaveBeenCalledOnce()
    expect(publish.mock.calls[0]).toContainEqual(
      expect.objectContaining({ address: SIPA, day: 20000, nonce: 7 }),
    )
    expect(forgetSubscriptions).toHaveBeenCalledOnce()
  })

  it("skips a record from another deployment", async () => {
    await seedRecord(`0x${"99".repeat(20)}` as Address)
    const publish = spyPublish()

    await getSipaDepositGateway().rebroadcast(wallet, {} as never, SIPA)

    expect(publish).not.toHaveBeenCalled()
  })

  it("holds while a slot broadcast is still pending", async () => {
    await seedRecord()
    const slotKey = `webwallet.sipa.address.${getConfig().network}.${PORTAL}.${ACCOUNT}.alice`
    writeCachedSipa(slotKey, {
      address: `0x${"cd".repeat(20)}`,
      day: 20000,
      nonce: 8,
      published: false,
      broadcastTxHash: `0x${"22".repeat(32)}`,
    } as never)
    receiptStatus = "pending"
    const publish = spyPublish()

    await getSipaDepositGateway().rebroadcast(wallet, {} as never, SIPA)

    expect(publish).not.toHaveBeenCalled()
  })

  it("holds while a user flow runs", async () => {
    await seedRecord()
    const publish = spyPublish()

    await runUserFlow(() => getSipaDepositGateway().rebroadcast(wallet, {} as never, SIPA))

    expect(publish).not.toHaveBeenCalled()
  })
})
