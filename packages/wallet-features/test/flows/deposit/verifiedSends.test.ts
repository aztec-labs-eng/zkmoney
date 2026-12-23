// @vitest-environment node
/** The verified Task's sends derive an address again on the factory that derived it. */
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { describe, expect, it } from "vitest"
import type { ObsidionWallet } from "@obsidion/sdk"
import type { SipaDeposit, SipaKeys } from "@obsidion/front-core"
import {
  verifiedSends,
  type VerifiedSendSession,
} from "@obsidion/wallet-features/flows/deposit/verifiedSends"
import { REPLACED_FACTORY, ROUTES, SIPA } from "./verifiedHarness"

const NODE_DOWN = new Error("node down")

describe("verifiedSends", () => {
  it.each([
    ["sends for an address the replaced factory derives", REPLACED_FACTORY, NODE_DOWN],
    [
      "refuses an address its factory does not derive",
      ROUTES.sipaFactory,
      "deposit.addressRetired",
    ],
  ])("%s", async (_, sipaFactory, outcome) => {
    // Only the replaced factory predicts the record's address.
    const readContract = async ({ address }: { address: string }) =>
      address === REPLACED_FACTORY ? SIPA : "0x00000000000000000000000000000000000000ee"
    const session = { page: { chain: { l1Client: () => ({ readContract }) } } }
    // The first read past the address check fails.
    const wallet = { pxe: {}, node: { getContract: () => Promise.reject(NODE_DOWN) } }
    const recipient = AztecAddress.fromStringUnsafe(`0x0a${"a1".repeat(31)}`)
    const sends = verifiedSends(session as unknown as VerifiedSendSession)(
      wallet as unknown as ObsidionWallet,
      { recipient, recoveryAccount: EthAddress.fromNumber(1).toString() } as SipaKeys,
    )
    const record = {
      sipaAddress: SIPA,
      recipientL2Address: recipient.toString(),
      messageSecret: new Fr(1).toString(),
      origin: { sipaFactory },
    } as unknown as SipaDeposit

    const sent = sends.authorize(record, ROUTES, 1, { operationId: "a", onTxHash: async () => {} })

    if (outcome === NODE_DOWN) await expect(sent).rejects.toBe(NODE_DOWN)
    else await expect(sent).rejects.toMatchObject({ code: outcome })
  })
})
