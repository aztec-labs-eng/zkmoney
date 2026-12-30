// @vitest-environment node
import { Fr } from "@aztec-labs/aztec.js/fields"
import { concat, pad, type Address, type Hex } from "viem"
import { describe, expect, it } from "vitest"
import { hideOwnAccount, ownL1Account } from "../../../src/engine/page/accountPrivacy"
import type { L1ExitChannel, L1Exits } from "../../../src/engine/page/page"

/** The live v6 account factory, and what its `predictAccountAddress` answers for `secret`'s bootstrap key. */
const FACTORY = "0x187d19eccbf2909ad3d71b798a8704d950b9c3ee"
const ACCOUNT = "0x97928bb2ca0a41b3c387Ed9541977b52a6C39073"
const PORTAL = `0x${"90".repeat(20)}` as Address
const OTHER = `0x${"0e".repeat(20)}` as Address
const secret = new Fr(7n)
const TX = `0x${"11".repeat(32)}` as Hex
const tuple = { read: async () => ({ accountFactory: FACTORY }) }
const keys = (secret: Fr | undefined) => ({ getSecretKey: async () => secret })
/** A call whose last argument is `address`, as an ABI encoder writes it. */
const naming = (address: Address) => concat(["0x12345678", pad(address)])

/** The exits of the user whose secret is `secret`, and the calls that got past them. */
function exitsOf(secret: Fr | undefined) {
  const sent: Hex[] = []
  const send = async (data: Hex) => {
    sent.push(data)
    return TX
  }
  const channel = (target: Address): L1ExitChannel => ({
    target,
    sendTransaction: (_, data) => send(data),
    waitForReceipt: async () => true,
  })
  const exits: L1Exits = {
    viaHelperPage: () => false,
    walletChannel: async () => channel(OTHER),
    helperPageChannel: ({ destination }) => channel(destination),
    helperPageTransfer: ({ tx }) => send(tx.data),
  }
  return { exits: hideOwnAccount(exits, () => ownL1Account(keys(secret), tuple)), sent }
}

const refusal = { code: "tx.publishesAccount" }

describe("a transaction that names the user's own account", () => {
  const display = { title: "", lines: [] }
  const helper = { chainId: 1, publicClient: {} as never, display }

  it("is refused on every way out, before anything is sent", async () => {
    const { exits, sent } = exitsOf(secret)
    const wallet = await exits.walletChannel({})
    const page = exits.helperPageChannel({ ...helper, destination: OTHER })
    for (const data of [naming(ACCOUNT), naming(ACCOUNT.toLowerCase() as Address)]) {
      await expect(wallet.sendTransaction(PORTAL, data)).rejects.toMatchObject(refusal)
      await expect(page.sendTransaction(PORTAL, data)).rejects.toMatchObject(refusal)
      await expect(
        exits.helperPageTransfer({ tx: { to: PORTAL, data, chainId: 1 }, display }),
      ).rejects.toMatchObject(refusal)
    }
    await expect(wallet.sendTransaction(ACCOUNT, "0x")).rejects.toMatchObject(refusal)
    expect(sent).toEqual([])
  })

  it("is sent when the channel publishes that account, and refused when it publishes another", async () => {
    const { exits, sent } = exitsOf(secret)
    const recovery = await exits.walletChannel({ publishes: [ACCOUNT.toLowerCase() as Address] })
    await expect(recovery.sendTransaction(PORTAL, naming(ACCOUNT))).resolves.toBe(TX)
    const withdrawal = await exits.walletChannel({ publishes: [OTHER] })
    await expect(withdrawal.sendTransaction(PORTAL, naming(ACCOUNT))).rejects.toMatchObject(refusal)
    expect(sent).toEqual([naming(ACCOUNT)])
  })
})

it("sends what names nobody but others, and anything of a visitor with no account", async () => {
  const signedIn = await exitsOf(secret).exits.walletChannel({})
  await expect(signedIn.sendTransaction(PORTAL, naming(OTHER))).resolves.toBe(TX)
  const visitor = await exitsOf(undefined).exits.walletChannel({})
  await expect(visitor.sendTransaction(PORTAL, naming(ACCOUNT))).resolves.toBe(TX)
})
