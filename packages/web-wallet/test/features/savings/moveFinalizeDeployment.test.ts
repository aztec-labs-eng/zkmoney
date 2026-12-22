// @vitest-environment node
import type { OxideBridge } from "@obsidion/core/oxide"
import type { Address } from "viem"
import { expect, it } from "vitest"
import { moveFinalizeDeployment } from "@obsidion/wallet-features/flows/savings/movesSession"
import { holdingsOf } from "../../support/holdings"

const bridge = (byte: string) => {
  const portal = `0x${byte.repeat(20)}` as Address
  const l2Token = `0x${byte.repeat(32)}`
  return { portal, l2Token, tuple: { portal, l2Token } as OxideBridge["tuple"] }
}
const NEW = bridge("b1")
const OLD = bridge("b2")
const RETIRED = bridge("b3")
const signerOf = (l2Token: string) => ({ signs: l2Token })

/** A page whose deployment holds the new bridge's shares and the old one's. */
const session = {
  page: {
    config: { holdings: ["fea-sky-0"] },
    chain: {
      holdings: { read: async () => holdingsOf(NEW, OLD) },
      portalTuple: () => ({ read: async () => RETIRED.tuple }),
      teeSignerOfToken: async (l2Token: string) => signerOf(l2Token),
    },
  },
} as unknown as Parameters<typeof moveFinalizeDeployment>[0]

it.each([
  ["the older bridge Savings moved on from", OLD, OLD],
  ["a portal no holding names, read off the chain", RETIRED, RETIRED],
  ["no portal, on the holding the profile lists", undefined, NEW],
])("finalizes a move out's burn that names %s, with its co-signer", async (_, burned, on) => {
  const deployment = burned && { portal: burned.portal, l2Token: burned.l2Token }
  await expect(moveFinalizeDeployment(session, { deployment })).resolves.toEqual({
    tuple: on.tuple,
    signer: signerOf(on.l2Token),
  })
})
