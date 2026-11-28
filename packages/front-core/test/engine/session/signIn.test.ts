import { describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { getContractAddress, type Address } from "viem"
import { predictAccountAddressLocally } from "@obsidion/l1-contracts/account.js"
import { composeWireNameHash } from "../../../src/core/services/wireDomain"
import { StoredAddressMismatchError } from "../../../src/core/services/selectRecoveredMsk"
import { deriveBootstrapKey } from "../../../src/oxide/oxideAccountKeys"
import { signIn, type SignInChain } from "../../../src/engine/session/signIn"

const FACTORY = "0x00000000000000000000000000000000000000f1" as Address
const REGISTRY = "0x00000000000000000000000000000000000000f2" as Address
const METADATA = "0x00000000000000000000000000000000000000f3" as Address
const ROLLUP = "7"
const ENS = "zk.eth"
const ZERO_HASH = `0x${"00".repeat(32)}` as const
const NAME_HASH = composeWireNameHash("alice", ENS)

const msk = Fr.random()
const other = Fr.random()
const ACCOUNT = predictAccountAddressLocally(FACTORY, deriveBootstrapKey(msk).address)
const ADDRESS = new Map([
  [msk.toString(), `0x${"11".repeat(32)}`],
  [other.toString(), `0x${"22".repeat(32)}`],
])
const addressOf = (key: Fr) => ADDRESS.get(key.toString())!

/** A chain whose one anchor names `anchored`, and whose Registry names `msk`'s account. */
function chainWith(registry: {
  anchored?: readonly Fr[]
  nameHash?: `0x${string}`
  recordAddress?: string
}): SignInChain {
  const anchored = registry.anchored ?? [msk]
  return {
    deriveAddress: async (key) => addressOf(key),
    tiers: [
      {
        name: "registry",
        probes: [async (key) => (anchored.some((a) => a.equals(key)) ? "anchored" : "absent")],
      },
    ],
    identity: {
      reader: {
        readNameOf: async (_registry, account) =>
          account === ACCOUNT ? registry.nameHash ?? NAME_HASH : ZERO_HASH,
        readAccountMetadataRegistry: async () => METADATA,
        readUserRecord: async () =>
          ({
            l2Address: registry.recordAddress ?? addressOf(msk),
            rollupVersion: BigInt(ROLLUP),
          } as never),
        readNamePortalRegistry: async () => REGISTRY,
        readFactoryImplementation: async () => getContractAddress({ from: FACTORY, nonce: 1n }),
      },
      catalog: [
        {
          fpcAddress: `0x${"0a".repeat(32)}`,
          accountFactory: FACTORY,
          namePortal: "0x00000000000000000000000000000000000000e1",
          rollupVersion: ROLLUP,
        },
      ],
      registry: REGISTRY,
      rollupVersion: ROLLUP,
    },
    ensDomain: ENS,
  }
}

const answer = (names: readonly (string | undefined)[] = []) => ({
  candidates: { first: other, second: msk },
  preferredSlot: "first" as const,
  candidateSource: "webauthn" as const,
  names,
})

describe("signIn", () => {
  it("names the claimed account's tag by the first name that hashes to its claim", async () => {
    const step = await signIn(chainWith({}), answer([undefined, "bob", "@Alice.zk.eth", "alice"]))

    expect(step).toMatchObject({
      kind: "claimed",
      key: { msk, slot: "second", address: addressOf(msk) },
      identity: { account: ACCOUNT, nameHash: NAME_HASH },
      tag: "alice",
    })
  })

  it("leaves the tag to the host when no name hashes to the claim", async () => {
    const step = await signIn(chainWith({}), answer(["bob"]))

    expect(step).toMatchObject({ kind: "claimed" })
    expect(step).not.toHaveProperty("tag")
  })

  it.each([
    ["no anchor names a candidate", { anchored: [] }, { kind: "unknown" }],
    ["an anchor names both candidates", { anchored: [msk, other] }, { kind: "ambiguous" }],
    [
      "the Registry names no account for the key",
      { nameHash: ZERO_HASH },
      { kind: "unclaimed", key: { msk, slot: "second", address: addressOf(msk) } },
    ],
    [
      "the Registry's record names another address",
      { recordAddress: `0x${"33".repeat(32)}` },
      { kind: "unverified", key: { msk }, accounts: [ACCOUNT] },
    ],
  ] as const)("%s", async (_, registry, expected) => {
    expect(await signIn(chainWith(registry), answer(["alice"]))).toMatchObject(expected)
  })

  it("picks the key by the host's record address and opens the account at the derived one", async () => {
    const recorded = `0x${"44".repeat(32)}`
    const chain = {
      ...chainWith({ anchored: [] }),
      recordAddress: async (key: Fr) => (key.equals(msk) ? recorded : addressOf(key)),
    }

    const step = await signIn(chain, { ...answer(["alice"]), expectedAddress: recorded })

    expect(step).toMatchObject({ kind: "claimed", key: { msk, address: addressOf(msk) } })
  })

  it("reads no more of the chain once the host's attempt ends during the anchors", async () => {
    let active = true
    const chain = chainWith({})
    const [anchor] = chain.tiers[0]!.probes
    const readNameOf = vi.fn(chain.identity.reader.readNameOf)
    const ending: SignInChain = {
      ...chain,
      tiers: [
        {
          name: "registry",
          probes: [
            async (key, address) => {
              active = false
              return anchor!(key, address)
            },
          ],
        },
      ],
      identity: { ...chain.identity, reader: { ...chain.identity.reader, readNameOf } },
    }

    expect(await signIn(ending, answer(["alice"]), () => active)).toEqual({ kind: "stopped" })
    expect(readNameOf).not.toHaveBeenCalled()
  })

  it("refuses a host record that no candidate reproduces", async () => {
    const step = signIn(chainWith({}), { ...answer(), expectedAddress: `0x${"55".repeat(32)}` })

    await expect(step).rejects.toBeInstanceOf(StoredAddressMismatchError)
  })
})
