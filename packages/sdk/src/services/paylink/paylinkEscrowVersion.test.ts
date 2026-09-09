/**
 * Sandbox-free. The current escrow compile is the real one; a second "version" of the direct
 * escrow is faked by vendoring the email escrow's artifact under a v2 interface id, so the two
 * candidates derive different addresses from the same keys.
 */
import { readFileSync } from "node:fs"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import {
  type ContractInstanceWithAddress,
  getContractClassFromArtifact,
} from "@aztec/stdlib/contract"
import { computeSiloedPrivateInitializationNullifier } from "@aztec/stdlib/hash"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import {
  getHardcodedArtifact,
  registerVendoredArtifacts,
  resetVendoredArtifacts,
} from "@obsidion/contracts"
import { derivePaylinkKeys } from "./paylinkKeys.js"
import {
  currentEscrowInterfaceId,
  deriveEscrowInstance,
  escrowVersionForLink,
  escrowVersions,
  UnsupportedPaylinkVersionError,
} from "./paylinkEscrowVersion.js"

const EMAIL_JSON = new URL(
  "../../../../contracts/src/artifacts/target/paylink_email/paylink_email-PaylinkEmail.json",
  import.meta.url,
)

const contractService = {
  getArtifactForContract: (name: string) => getHardcodedArtifact(name as never),
}
const keys = await derivePaylinkKeys({ secretKey: Fr.random(), taggingSecret: Fr.random() })
let v2ClassId: string
let load: ReturnType<typeof vi.fn>

async function initNullifierOf(instance: ContractInstanceWithAddress): Promise<string> {
  return (
    await computeSiloedPrivateInitializationNullifier(instance.address, instance.initializationHash)
  ).toString()
}

/** `onChain` names init nullifiers the node reports; `pxeRegistered` names addresses the PXE knows. */
function deps(onChain: Set<string> = new Set(), pxeRegistered: Set<string> = new Set()) {
  const seen: string[] = []
  const pxe = {
    getContractInstance: vi.fn(async (address: { toString(): string }) =>
      pxeRegistered.has(address.toString()) ? { address } : undefined,
    ),
  }
  const node = {
    findLeavesIndexes: vi.fn(async (_b: unknown, _t: unknown, nullifiers: Fr[]) => {
      seen.push(...nullifiers.map((nf) => nf.toString()))
      return nullifiers.map((nf) => (onChain.has(nf.toString()) ? { data: 1n } : undefined))
    }),
  }
  return { contractService, pxe, node: node as never, seen }
}

beforeAll(async () => {
  const emailArtifact = (await import("@aztec/stdlib/abi")).loadContractArtifact(
    JSON.parse(readFileSync(EMAIL_JSON, "utf8")),
  )
  v2ClassId = (await getContractClassFromArtifact(emailArtifact)).id.toString()
})

// Fresh table + load spy + artifact cache per test, so call counts on `load` aren't polluted by
// another test's earlier resolution of the same vendored class id.
beforeEach(() => {
  load = vi.fn(async () => ({ default: JSON.parse(readFileSync(EMAIL_JSON, "utf8")) }))
  resetVendoredArtifacts()
  registerVendoredArtifacts({
    [v2ClassId]: { family: "paylinkDirect", interfaceId: "paylink-direct-v2", load },
  })
})
afterAll(() => resetVendoredArtifacts())

describe("escrowVersions", () => {
  it("lists the build's own compile first, then vendored versions, without loading them", async () => {
    const versions = await escrowVersions({ contractService }, DEFAULT_CONTRACTS.paylinkDirect)
    expect(versions.map((v) => v.interfaceId)).toEqual([
      currentEscrowInterfaceId(DEFAULT_CONTRACTS.paylinkDirect),
      "paylink-direct-v2",
    ])
    expect(versions[1]!.classId).toBe(v2ClassId.toLowerCase())
    expect((await versions[0]!.loadArtifact()).name).toBe("PaylinkDirect")
    expect(load).not.toHaveBeenCalled()
  })
})

describe("escrowVersionForLink", () => {
  it("resolves the declared current interface without loading the vendored artifact", async () => {
    const d = deps()
    const v = await escrowVersionForLink(d, {
      paylinkType: "paylinkDirect",
      publicKeys: keys.publicKeys,
      escrowInterfaceId: currentEscrowInterfaceId(DEFAULT_CONTRACTS.paylinkDirect),
    })
    expect(v.interfaceId).toBe(currentEscrowInterfaceId(DEFAULT_CONTRACTS.paylinkDirect))
    await v.loadArtifact()
    expect(load).not.toHaveBeenCalled()
  })

  it("uses the declared vendored interface without touching the chain, loading its artifact once", async () => {
    const d = deps()
    const v = await escrowVersionForLink(d, {
      paylinkType: "paylinkDirect",
      publicKeys: keys.publicKeys,
      escrowInterfaceId: "paylink-direct-v2",
    })
    expect(v.interfaceId).toBe("paylink-direct-v2")
    expect(d.seen).toEqual([])
    expect(load).not.toHaveBeenCalled()
    expect((await v.loadArtifact()).name).toBe("PaylinkEmail")
    expect(load).toHaveBeenCalledTimes(1)
  })

  it("fails typed, before any derivation, on an interface this build does not know", async () => {
    const d = deps()
    await expect(
      escrowVersionForLink(d, {
        paylinkType: "paylinkDirect",
        publicKeys: keys.publicKeys,
        escrowInterfaceId: "paylink-direct-v9",
      }),
    ).rejects.toBeInstanceOf(UnsupportedPaylinkVersionError)
    expect(d.seen).toEqual([])
  })

  it("without a declaration, takes the newest version whose escrow is initialized on chain", async () => {
    const versions = await escrowVersions({ contractService }, DEFAULT_CONTRACTS.paylinkDirect)
    const olderEscrow = await deriveEscrowInstance(
      await versions[1]!.loadArtifact(),
      keys.publicKeys,
    )
    const olderNullifier = await initNullifierOf(olderEscrow)
    const d = deps(new Set([olderNullifier]))
    const v = await escrowVersionForLink(d, {
      paylinkType: "paylinkDirect",
      publicKeys: keys.publicKeys,
    })
    expect(v.interfaceId).toBe("paylink-direct-v2")
    const currentEscrow = await deriveEscrowInstance(
      await versions[0]!.loadArtifact(),
      keys.publicKeys,
    )
    const currentNullifier = await initNullifierOf(currentEscrow)
    // Newest first: the current compile's escrow was checked before the older one.
    expect(d.seen).toEqual([currentNullifier, olderNullifier])
  })

  it("an older escrow on chain wins even when a newer candidate is only PXE-registered", async () => {
    const versions = await escrowVersions({ contractService }, DEFAULT_CONTRACTS.paylinkDirect)
    const currentEscrow = await deriveEscrowInstance(
      await versions[0]!.loadArtifact(),
      keys.publicKeys,
    )
    const olderEscrow = await deriveEscrowInstance(
      await versions[1]!.loadArtifact(),
      keys.publicKeys,
    )
    const olderNullifier = await initNullifierOf(olderEscrow)
    const d = deps(new Set([olderNullifier]), new Set([currentEscrow.address.toString()]))
    const v = await escrowVersionForLink(d, {
      paylinkType: "paylinkDirect",
      publicKeys: keys.publicKeys,
    })
    expect(v.interfaceId).toBe("paylink-direct-v2")
  })

  it("without a declaration and nothing initialized, stands on the current compile", async () => {
    const d = deps()
    const v = await escrowVersionForLink(d, {
      paylinkType: "paylinkDirect",
      publicKeys: keys.publicKeys,
    })
    expect(v.interfaceId).toBe(currentEscrowInterfaceId(DEFAULT_CONTRACTS.paylinkDirect))
  })

  it("with a single known version, resolves without a chain read", async () => {
    const d = deps()
    const v = await escrowVersionForLink(d, {
      paylinkType: "paylinkEmail",
      publicKeys: keys.publicKeys,
    })
    expect(v.interfaceId).toBe(currentEscrowInterfaceId(DEFAULT_CONTRACTS.paylinkEmail))
    expect(d.seen).toEqual([])
  })
})
