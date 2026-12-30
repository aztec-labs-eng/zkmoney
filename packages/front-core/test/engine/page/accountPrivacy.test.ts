// @vitest-environment node
import { Fr } from "@aztec-labs/aztec.js/fields"
import { concat, pad, type Address, type Hex } from "viem"
import { describe, expect, it } from "vitest"
import { hideOwnAccount, ownL1Account } from "../../../src/engine/page/accountPrivacy"
import type { L1ExitChannel, L1Exits } from "../../../src/engine/page/page"

const FACTORY = `0x${"fa".repeat(20)}` as Address
const PORTAL = `0x${"90".repeat(20)}` as Address
const OTHER = `0x${"0e".repeat(20)}` as Address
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

const secret = new Fr(7n)
const account = async () => (await ownL1Account(keys(secret), tuple))!
const refusal = { code: "tx.publishesAccount" }

describe("a transaction that names the user's own account", () => {
  const display = { title: "", lines: [] }
  const helper = { chainId: 1, publicClient: {} as never, display }

  it("is refused on every way out, before anything is sent", async () => {
    const own = await account()
    const { exits, sent } = exitsOf(secret)
    const wallet = await exits.walletChannel({})
    const page = exits.helperPageChannel({ ...helper, destination: OTHER })
    for (const data of [naming(own), naming(own.toLowerCase() as Address)]) {
      await expect(wallet.sendTransaction(PORTAL, data)).rejects.toMatchObject(refusal)
      await expect(page.sendTransaction(PORTAL, data)).rejects.toMatchObject(refusal)
      await expect(
        exits.helperPageTransfer({ tx: { to: PORTAL, data, chainId: 1 }, display }),
      ).rejects.toMatchObject(refusal)
    }
    await expect(wallet.sendTransaction(own, "0x")).rejects.toMatchObject(refusal)
    expect(sent).toEqual([])
  })

  it("is sent when the channel publishes that account, and refused when it publishes another", async () => {
    const own = await account()
    const { exits, sent } = exitsOf(secret)
    const recovery = await exits.walletChannel({ publishes: [own.toLowerCase() as Address] })
    await expect(recovery.sendTransaction(PORTAL, naming(own))).resolves.toBe(TX)
    const withdrawal = await exits.walletChannel({ publishes: [OTHER] })
    await expect(withdrawal.sendTransaction(PORTAL, naming(own))).rejects.toMatchObject(refusal)
    expect(sent).toEqual([naming(own)])
  })
})

it("sends what names nobody but others, and anything of a visitor with no account", async () => {
  const signedIn = await exitsOf(secret).exits.walletChannel({})
  await expect(signedIn.sendTransaction(PORTAL, naming(OTHER))).resolves.toBe(TX)
  const visitor = await exitsOf(undefined).exits.walletChannel({})
  await expect(visitor.sendTransaction(PORTAL, naming(await account()))).resolves.toBe(TX)
})
