// @vitest-environment node
/** A pass with `clientFor`: what each SIPA's reads name, and how the due scans start. */
import { expect, it } from "vitest"
import { createPublicClient, custom, type Address, type PublicClient } from "viem"
import type { Spread } from "../../../src/engine/spread"
import { DAI, FEE, PORTAL, pipelineWorld } from "./world"

const ONE = 10n ** 18n
const STRAY_CLONE = "0x00000000000000000000000000000000000000c5" as Address

it("reads each SIPA's block times and sweep emitters in its own client, and spreads the due scans", async () => {
  const w = await pipelineWorld()
  const [a, b] = [await w.announced(1), await w.announced(2)]
  for (const [sipa, index] of [
    [a, 7n],
    [b, 8n],
  ] as const) {
    w.pay(sipa.address, ONE)
    w.sweep(sipa, index)
  }
  // A deposit to A's commitment from a clone no plan tracks.
  w.pay(STRAY_CLONE, ONE)
  w.l1.sweep({
    sipa: STRAY_CLONE,
    token: DAI,
    gross: ONE,
    credit: ONE - FEE,
    index: 3n,
    commitment: a.commitment,
    portal: PORTAL,
  })
  w.l1.intentOf.set(STRAY_CLONE.toLowerCase(), 1)

  const sent: [string, string][] = []
  const client = (name: string) =>
    createPublicClient({
      transport: custom({
        request: (r) => {
          sent.push([name, r.method])
          return w.l1.client.request(r as never)
        },
      }),
    }) as PublicClient
  const spreads: unknown[][] = []
  const spread: Spread = async (items, run) => {
    spreads.push([...items])
    for (const item of items) await run(item)
  }

  expect(
    await w.scan({
      publicClient: client("shared"),
      clientFor: (sipa) => client(sipa.toLowerCase()),
      spread,
    }),
  ).toMatchObject({ failed: 0 })

  const via = (method: string) => new Set(sent.filter(([, m]) => m === method).map(([n]) => n))
  expect(via("eth_getBlockByNumber")).toEqual(
    new Set([a.address, b.address].map((x) => x.toLowerCase())),
  )
  expect(via("eth_getTransactionReceipt")).toEqual(new Set([a.address.toLowerCase()]))
  const due = spreads.find((items) =>
    items.every((i) => typeof i === "object" && i !== null && "sipaAddress" in i),
  )
  expect(due).toHaveLength(2)
})
