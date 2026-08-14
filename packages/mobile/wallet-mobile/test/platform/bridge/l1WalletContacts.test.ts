import { beforeEach, describe, expect, it } from "vitest"
import { ContactStorage } from "@obsidion/front-core"

import { upsertDepositL1WalletContact } from "../../../src/platform/bridge/l1WalletContacts"
import { InMemoryStorage } from "../../helpers/InMemoryStorage"

const ADDR = "0xabcdef0123456789abcdef0123456789abcdef01"

describe("upsertDepositL1WalletContact", () => {
  beforeEach(() => {
    ContactStorage.resetForTests()
    ContactStorage.get(new InMemoryStorage())
  })

  it("resolves WalletConnect catalog metadata before persisting", async () => {
    await upsertDepositL1WalletContact({
      address: ADDR,
      walletId: "1ae92b26df02f0abca6304df07debccd18262fdf5fe82daa81593582dac9a369",
      walletName: "Rainbow",
      walletImageUrl: "https://example/rainbow.png",
      lastUsedAt: 1234,
    })

    const [entry] = await ContactStorage.get().getEntries()
    expect(entry).toMatchObject({
      name: "Rainbow",
      address: ADDR,
      l1Wallet: {
        provider: "rainbow",
        walletId: "1ae92b26df02f0abca6304df07debccd18262fdf5fe82daa81593582dac9a369",
        walletName: "Rainbow",
        imageUrl: "https://example/rainbow.png",
        provenance: "deposit-attested",
        lastUsedAt: 1234,
      },
    })
  })

  it("strips the emoji from Rainbow's WalletConnect peer name", async () => {
    await upsertDepositL1WalletContact({
      address: ADDR,
      walletName: "🌈 Rainbow",
      lastUsedAt: 1234,
    })

    const [entry] = await ContactStorage.get().getEntries()
    expect(entry).toMatchObject({
      name: "Rainbow",
      l1Wallet: { walletName: "Rainbow", provider: "rainbow" },
    })
  })

  it("ignores unknown or placeholder addresses", async () => {
    await upsertDepositL1WalletContact({
      address: "unknown",
      walletName: "Rainbow",
    })

    expect(await ContactStorage.get().getEntries()).toEqual([])
  })

  it("does not persist a contact for a mint (zero-address funder)", async () => {
    await upsertDepositL1WalletContact({
      address: "0x0000000000000000000000000000000000000000",
    })

    expect(await ContactStorage.get().getEntries()).toEqual([])
  })
})
