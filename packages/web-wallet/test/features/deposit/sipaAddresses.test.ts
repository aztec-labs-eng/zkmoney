// @vitest-environment node
/** A deposit address hand-out: always a fresh derivation. */
import { afterEach, expect, it, vi } from "vitest"
import type { Address } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  createSipaDeposits,
  encodeRecord,
  fixed,
  memoryBackend,
  openDatabase,
  type SipaDeposit,
} from "@obsidion/front-core"
import { createSipaAddresses } from "@obsidion/wallet-features/flows/deposit/sipaAddresses"
import { defaultConfig, testPage } from "../../support/page"

const NODE_DOWN = new Error("node down")

const ACCOUNT = `0x${"a1".repeat(32)}`
const TUPLE = {
  rollupVersion: "7",
  portal: "0x00000000000000000000000000000000000000a0",
  forwardingTable: "0x00000000000000000000000000000000000000fb",
} as OxideEnvTuple
const TODAY = Math.floor(Date.now() / 86_400_000)

/** One of the account's own addresses, derived today and never paid. */
const own = (address: string, over: Partial<SipaDeposit> = {}): SipaDeposit => ({
  sipaAddress: address as Address,
  recipientL2Address: ACCOUNT,
  messageSecret: "0x1",
  recipientHash: "0x2",
  recoveryAddress: "",
  l1ChainId: 31337,
  networkId: "0xnet",
  amountAtomic: "0",
  tokenSymbol: "DAI",
  phase: "resolved",
  startTime: 1,
  slot: { day: TODAY, nonce: 1 },
  ...over,
})

/** The account's addresses over `records`; the first L2 read of a derivation fails. */
async function addressesOver(records: SipaDeposit[], tuple: OxideEnvTuple = TUPLE) {
  const backend = memoryBackend()
  // Saved by this version: no migration runs over it.
  await backend.apply([
    ...records.map((r): [string, string] => [
      `acct/sipaDeposits/${r.sipaAddress}`,
      encodeRecord(r),
    ]),
    ["acct/meta/sipaDeposits", "7"],
  ])
  const store = createSipaDeposits({
    db: openDatabase(backend),
    account: true,
    now: () => Date.now(),
  })
  const getBlock = vi.fn(async () => {
    throw NODE_DOWN
  })
  const addresses = createSipaAddresses({
    page: testPage(undefined, defaultConfig, { tuple }),
    store,
    wallet: fixed("wallet", { node: { getBlock }, networkId: "0xnet" } as never),
    keys: fixed("keys", { recipient: { toString: () => ACCOUNT } } as never),
    discovery: () => fixed("discovery", {} as never),
    deployments: () => ({ read: async () => [] } as never),
    wakeBroadcasts: () => {},
  })
  return addresses
}

afterEach(() => vi.restoreAllMocks())

const UNPAID = "0x00000000000000000000000000000000000000c1"

it.each([
  [
    "the deposit screen",
    (a: Awaited<ReturnType<typeof addressesOver>>) => a.depositAddress("alice"),
  ],
  ["a request link", (a: Awaited<ReturnType<typeof addressesOver>>) => a.requestAddress()],
])("derives a fresh address for %s though an unpaid one is on record", async (_, ask) => {
  const addresses = await addressesOver([own(UNPAID)])
  await expect(ask(addresses)).rejects.toBe(NODE_DOWN)
})
