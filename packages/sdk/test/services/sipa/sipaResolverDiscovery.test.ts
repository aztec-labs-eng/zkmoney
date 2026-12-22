/**
 * SIPA resolver-operator discovery — unit tests. Pure L1-read composition, so the
 * PublicClient is a stub dispatching on functionName (plus the
 * `ResolverOperatorUpdated` log scans the candidate set comes from, in either registry schema); no
 * network, no PXE.
 */

import { afterEach, describe, expect, it } from "vitest"
import { type Abi, type Hex, type PublicClient, sha256 } from "viem"
import {
  fetchHistoricalResolverKeys,
  fetchHistoricalSipaResolverOperators,
  readAccountResolution,
  readSipaResolverOperatorEvents,
  resetResolverOperatorHistoryForTests,
  selectManifestResolverOperator,
  sipaResolverOperatorsOf,
  type SipaResolverOperatorRecord,
} from "../../../src/services/sipa/sipaResolverDiscovery.js"

const METADATA_REGISTRY = "0x0b903b955dbc0c97252f1ce9e43f8c26e8f5635f"
const OWNER_LIVE = "0xf902DF6c3d057230ac8c2FbD7a86aD03AFf2F871"
const OWNER_STALE = "0x1111111111111111111111111111111111111111"
const L2_LIVE = "0x2589c51355cabd0722def6dabd818a309c4a8fc2d4cbc3ce2bf2eaaf59318456"
const L2_STALE = "0x1e3946ea94b923f81e234eae1f8428873771588422e4f1002e6cea39162a04db"
const TABLE_LIVE = "0x1DDbB070F55c51b970cba7Ae185A1adC8BcC43DF"
const TABLE_STALE = "0xe49aBA0d10B72b11bd39a2E204f4d3aA9C466f78"
const ZERO = "0x0000000000000000000000000000000000000000"
// Operators' MLKEM1024-P384 public keys, 1,665 bytes each.
const KEY_LIVE: Hex = `0x${"a1".repeat(1665)}`
const KEY_STALE: Hex = `0x${"b2".repeat(1665)}`

/** resolverOperators(owner) tuple as the AccountMetadataRegistry ABI returns it (positional). */
const RECORDS: Record<string, [Hex, string, string, string]> = {
  [OWNER_LIVE]: [sha256(KEY_LIVE), L2_LIVE, "https://gw.live/{sender}/{data}.json", TABLE_LIVE],
  [OWNER_STALE]: [
    sha256(KEY_STALE),
    L2_STALE,
    "https://gw.stale/{sender}/{data}.json",
    TABLE_STALE,
  ],
}
const KEYS: Record<string, Hex> = { [OWNER_LIVE]: KEY_LIVE, [OWNER_STALE]: KEY_STALE }

/** What a rate-limited RPC enforces: a numeric window, capped, with no earliest/latest strings. */
const RPC_MAX_RANGE = 50_000n

/** A caller's window. The reader has no default: every caller states the range it wants served. */
const RANGE = { fromBlock: 11_650_012n, toBlock: 11_670_012n }

function assertServedRange(args: { fromBlock?: unknown; toBlock?: unknown }): void {
  const { fromBlock, toBlock } = args
  if (typeof fromBlock !== "bigint" || typeof toBlock !== "bigint") {
    throw new Error(`unbounded log scan: fromBlock=${String(fromBlock)} toBlock=${String(toBlock)}`)
  }
  if (toBlock - fromBlock > RPC_MAX_RANGE) throw new Error("exceed maximum block range: 50000")
}

type Entry = {
  publicKeyHash: Hex
  l2Address: string
  url: string
  oxidePortal: string
}

/** A `ResolverOperatorUpdated` log, as viem decodes it. */
const written = (
  owner: string,
  entry: Entry,
  blockNumber = 11_660_000n,
  logIndex = 0,
  publicKey: Hex = KEYS[owner] ?? KEY_LIVE,
) => ({
  args: { resolverOperator: owner, entry, publicKey },
  blockNumber,
  logIndex,
  removed: false,
})
const entryOf = (owner: string): Entry => {
  const [publicKeyHash, l2Address, url, oxidePortal] = RECORDS[owner]!
  return { publicKeyHash, l2Address, url, oxidePortal }
}

type LegacyEntry = Omit<Entry, "publicKeyHash"> & { publicKey: { x: bigint; y: bigint } }

/** A `ResolverOperatorUpdated` log of a registry from before shared secret commitments. */
const writtenLegacy = (
  owner: string,
  entry: LegacyEntry,
  blockNumber = 11_660_000n,
  logIndex = 0,
) => ({
  args: { resolverOperator: owner, entry },
  blockNumber,
  logIndex,
  removed: false,
})

/** Whether a scan reads the event of a registry from before shared secret commitments. */
const scansLegacy = (abi: Abi) =>
  abi.some(
    (item) =>
      item.type === "event" &&
      item.inputs.some(
        (input) => "components" in input && input.components.some((c) => c.name === "publicKey"),
      ),
  )

/**
 * A registry whose operator writes are `logs`, and `legacy` in the schema from before shared secret
 * commitments. A per-operator read throws: records come from the logs.
 */
function stubClient(
  logs: ReturnType<typeof written>[],
  legacy: ReturnType<typeof writtenLegacy>[] = [],
): PublicClient {
  return {
    getContractEvents: async (args: {
      abi: Abi
      eventName: string
      fromBlock?: unknown
      toBlock?: unknown
    }) => {
      if (args.eventName !== "ResolverOperatorUpdated") {
        throw new Error(`unexpected event scan: ${args.eventName}`)
      }
      assertServedRange(args)
      return scansLegacy(args.abi) ? legacy : logs
    },
    readContract: async (args: { functionName: string }) => {
      throw new Error(`unexpected read: ${args.functionName}`)
    },
  } as unknown as PublicClient
}

const operators = async (client: PublicClient, range = RANGE) =>
  sipaResolverOperatorsOf(await readSipaResolverOperatorEvents(client, METADATA_REGISTRY, range))

describe("readSipaResolverOperatorEvents and sipaResolverOperatorsOf", () => {
  it("builds each operator's record from its last event, with no per-operator read", async () => {
    const replaced = { ...entryOf(OWNER_LIVE), url: "https://gw.old/{sender}/{data}.json" }
    const records = await operators(
      stubClient([
        written(OWNER_LIVE, replaced, 1n),
        written(OWNER_STALE, entryOf(OWNER_STALE), 2n),
        written(OWNER_LIVE, entryOf(OWNER_LIVE), 3n),
      ]),
    )
    expect(records).toHaveLength(2)
    expect(records[0]).toEqual({
      owner: OWNER_LIVE,
      l2Address: L2_LIVE,
      url: "https://gw.live/{sender}/{data}.json",
      forwardingTable: TABLE_LIVE,
      // The key an account seals its resolver shared secret to.
      publicKey: KEY_LIVE,
    })
    expect(records[1]!.owner).toBe(OWNER_STALE)
  })

  it("refuses an event whose public key does not hash to its entry's hash", async () => {
    await expect(
      operators(stubClient([written(OWNER_LIVE, entryOf(OWNER_LIVE), 1n, 0, KEY_STALE)])),
    ).rejects.toThrow(/hashes to .*, not to its entry's hash/)
  })

  it("drops an operator whose last write left no record (empty url sentinel)", async () => {
    const cleared = {
      publicKeyHash: sha256("0x"),
      l2Address: `0x${"00".repeat(32)}`,
      url: "",
      oxidePortal: ZERO,
    }
    expect(
      await operators(
        stubClient([
          written(OWNER_LIVE, entryOf(OWNER_LIVE), 1n),
          written(OWNER_LIVE, cleared, 2n, 0, "0x"),
        ]),
      ),
    ).toEqual([])
  })

  it("returns an empty array when no operator has ever registered", async () => {
    expect(await operators(stubClient([]))).toEqual([])
  })
})

const SQUATTER = "0xbadbadbadbadbadbadbadbadbadbadbadbadbad0"
const URL_OLD = "https://gw.old/{sender}/{data}.json"
const URL_NEW = "https://gw.live/{sender}/{data}.json"
const URL_NEXT = "https://gw.next/{sender}/{data}.json"

const recordOf = (
  owner: string,
  forwardingTable: string,
  url: string,
  l2Address: string,
): SipaResolverOperatorRecord => ({
  owner: owner as SipaResolverOperatorRecord["owner"],
  l2Address: l2Address as SipaResolverOperatorRecord["l2Address"],
  url,
  forwardingTable: forwardingTable as SipaResolverOperatorRecord["forwardingTable"],
  publicKey: KEY_LIVE,
})

describe("selectManifestResolverOperator", () => {
  const live = recordOf(OWNER_LIVE, TABLE_LIVE, URL_NEW, L2_LIVE)
  const stale = recordOf(OWNER_STALE, TABLE_STALE, URL_OLD, L2_STALE)
  // Copies every field of the live record but its owner, and registered first.
  const squatter = { ...live, owner: SQUATTER as SipaResolverOperatorRecord["owner"] }

  it.each([
    [
      "the named owner, past a squatter with its table and URL",
      [squatter, stale, live],
      { forwardingTable: TABLE_LIVE, resolverOperator: OWNER_LIVE, resolverGatewayUrl: URL_NEW },
    ],
    [
      "the named owner when the manifest's URL differs from its record's",
      [squatter, live],
      {
        forwardingTable: TABLE_LIVE.toLowerCase(),
        resolverOperator: OWNER_LIVE.toLowerCase(),
        resolverGatewayUrl: URL_OLD,
      },
    ],
    [
      "the one owner matching table and URL when the manifest names none",
      [stale, live],
      { forwardingTable: TABLE_LIVE.toLowerCase(), resolverGatewayUrl: URL_NEW },
    ],
  ])("picks %s", (_, records, manifest) => {
    expect(selectManifestResolverOperator(records, manifest)).toEqual(live)
  })

  it.each([
    [
      "the named owner has no record for the table",
      [squatter, stale],
      { forwardingTable: TABLE_LIVE, resolverOperator: OWNER_LIVE },
      /no resolver-operator record/,
    ],
    [
      "no record matches the table and URL of a manifest that names no owner",
      [live, stale],
      { forwardingTable: TABLE_LIVE, resolverGatewayUrl: URL_OLD },
      /no resolver-operator record/,
    ],
    [
      "two owners match a manifest that names none",
      [squatter, live],
      { forwardingTable: TABLE_LIVE, resolverGatewayUrl: URL_NEW },
      /anti-squatter fail-closed/,
    ],
  ])("throws when %s", (_, records, manifest, error) => {
    expect(() => selectManifestResolverOperator(records, manifest)).toThrow(error)
  })
})

describe("fetchHistoricalSipaResolverOperators", () => {
  afterEach(() => resetResolverOperatorHistoryForTests())

  const L2_ROTATED = `0x${"12".repeat(32)}`
  const L2_SQUATTER = `0x${"34".repeat(32)}`
  const entry = (oxidePortal: string, url: string, l2Address: string): Entry => ({
    publicKeyHash: sha256(KEY_LIVE),
    l2Address,
    url,
    oxidePortal,
  })
  // The operator serves another table, then this one, then rotates its sender as it moves its
  // gateway. A squatter copies its table and each URL.
  const operator = [
    written(OWNER_LIVE, entry(TABLE_STALE, URL_OLD, L2_STALE), 1n),
    written(OWNER_LIVE, entry(TABLE_LIVE, URL_OLD, L2_LIVE), 2n),
    written(OWNER_LIVE, entry(TABLE_LIVE, URL_NEW, L2_ROTATED), 4n),
  ]
  const squatter = [
    written(SQUATTER, entry(TABLE_LIVE, URL_OLD, L2_SQUATTER), 3n),
    written(SQUATTER, entry(TABLE_LIVE, URL_NEW, L2_SQUATTER), 5n),
  ]

  it.each([
    [
      "names its owner, and a URL no record carries yet",
      [...operator, ...squatter],
      { forwardingTable: TABLE_LIVE, resolverOperator: OWNER_LIVE, resolverGatewayUrl: URL_NEXT },
    ],
    [
      "names no owner, and one owner's record matches its table and URL",
      operator,
      { forwardingTable: TABLE_LIVE, resolverGatewayUrl: URL_OLD },
    ],
  ])(
    "keeps the operator's senders across a URL change when the manifest %s",
    async (_, logs, manifest) => {
      const senders = await fetchHistoricalSipaResolverOperators(
        stubClient(logs),
        METADATA_REGISTRY,
        RANGE,
        manifest,
      )
      expect(senders.map((record) => record.l2Address)).toEqual([L2_LIVE, L2_ROTATED])
    },
  )

  it("refuses to pick between two owners when the manifest names none", async () => {
    await expect(
      fetchHistoricalSipaResolverOperators(
        stubClient([...operator, ...squatter]),
        METADATA_REGISTRY,
        RANGE,
        { forwardingTable: TABLE_LIVE, resolverGatewayUrl: URL_OLD },
      ),
    ).rejects.toThrow(/anti-squatter fail-closed/)
  })

  it("keeps the senders of a registry from before shared secret commitments", async () => {
    const legacy = (oxidePortal: string, url: string, l2Address: string, blockNumber: bigint) =>
      writtenLegacy(
        OWNER_LIVE,
        { publicKey: { x: 1n, y: 2n }, l2Address, url, oxidePortal },
        blockNumber,
      )
    const senders = await fetchHistoricalSipaResolverOperators(
      stubClient(
        [],
        [
          legacy(TABLE_STALE, URL_OLD, L2_STALE, 1n),
          legacy(TABLE_LIVE, URL_OLD, L2_LIVE, 2n),
          legacy(TABLE_LIVE, URL_NEW, L2_ROTATED, 4n),
        ],
      ),
      METADATA_REGISTRY,
      RANGE,
      { forwardingTable: TABLE_LIVE, resolverOperator: OWNER_LIVE },
    )
    expect(senders).toEqual([
      { owner: OWNER_LIVE, l2Address: L2_LIVE, url: URL_OLD, forwardingTable: TABLE_LIVE },
      { owner: OWNER_LIVE, l2Address: L2_ROTATED, url: URL_NEW, forwardingTable: TABLE_LIVE },
    ])
  })
})

describe("readAccountResolution", () => {
  const ACCOUNT = "0x4444444444444444444444444444444444444444"
  const USER_L2 = "0x0aa1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f"
  const SHARED_SECRET_COMMITMENT = `0x${"5e".repeat(32)}`

  function recordClient(hasRecord: boolean): PublicClient {
    return {
      readContract: async (args: { functionName: string; args?: unknown[] }) => {
        if (args.functionName === "hasUserRecord") return hasRecord
        if (args.functionName === "getUserRecord") {
          if (!hasRecord) throw new Error("reverted")
          return {
            l2Address: USER_L2,
            rollupVersion: 4127419662n,
            sharedSecretCommitment: SHARED_SECRET_COMMITMENT,
            resolverOperator: OWNER_LIVE,
          }
        }
        if (args.functionName === "resolverOperators") return RECORDS[(args.args as [string])[0]]
        throw new Error(`unexpected read: ${args.functionName}`)
      },
    } as unknown as PublicClient
  }

  it("returns the user record with the operator entry it names", async () => {
    const resolution = await readAccountResolution(recordClient(true), METADATA_REGISTRY, ACCOUNT)
    expect(resolution).toEqual({
      l2Address: USER_L2,
      rollupVersion: 4127419662n,
      sharedSecretCommitment: SHARED_SECRET_COMMITMENT,
      operator: {
        owner: OWNER_LIVE,
        l2Address: L2_LIVE,
        url: "https://gw.live/{sender}/{data}.json",
        forwardingTable: TABLE_LIVE,
      },
    })
  })

  it("is null for an account with no record", async () => {
    expect(await readAccountResolution(recordClient(false), METADATA_REGISTRY, ACCOUNT)).toBeNull()
  })
})

describe("fetchHistoricalResolverKeys", () => {
  afterEach(() => resetResolverOperatorHistoryForTests())

  it("returns every operator and key the registry published, a rotated key included", async () => {
    const entry = (
      owner: string,
      l2Address: string,
      publicKey: { x: bigint; y: bigint },
      logIndex: number,
    ) =>
      writtenLegacy(
        owner,
        { publicKey, l2Address, url: "u", oxidePortal: TABLE_LIVE },
        1n,
        logIndex,
      )
    const client = stubClient(
      [],
      [
        entry(OWNER_LIVE, L2_LIVE, { x: 1n, y: 2n }, 0),
        entry(OWNER_LIVE, L2_LIVE, { x: 7n, y: 8n }, 1),
        entry(OWNER_STALE, L2_STALE, { x: 1n, y: 2n }, 2),
        entry(OWNER_STALE, L2_STALE, { x: 3n, y: 4n }, 3),
      ],
    )

    expect(await fetchHistoricalResolverKeys(client, METADATA_REGISTRY, RANGE)).toEqual([
      { owner: OWNER_LIVE, resolverPublicKey: { x: 1n, y: 2n } },
      { owner: OWNER_LIVE, resolverPublicKey: { x: 7n, y: 8n } },
      { owner: OWNER_STALE, resolverPublicKey: { x: 1n, y: 2n } },
      { owner: OWNER_STALE, resolverPublicKey: { x: 3n, y: 4n } },
    ])
  })

  it("has none on a registry that holds shared secret commitments", async () => {
    const client = stubClient([written(OWNER_LIVE, entryOf(OWNER_LIVE))])
    expect(await fetchHistoricalResolverKeys(client, METADATA_REGISTRY, RANGE)).toEqual([])
  })
})
