/**
 * Sandbox-free: resolution from declared ids against the real vendored table and this build's own
 * artifacts, plus the adapter tables covering every supported interface id.
 */
import { beforeAll, describe, expect, it, vi } from "vitest"
import { CURRENT_INTERFACE_IDS, SUPPORTED_INTERFACE_IDS } from "@obsidion/core/constants"
import { registerVendoredArtifacts, resetVendoredArtifacts } from "@obsidion/contracts"
import { VENDORED_ARTIFACTS } from "@obsidion/contracts/vendored"
import {
  CLAIM_FPC_ADAPTERS,
  OXIDE_TOKEN_ADAPTERS,
  PAYLINK_ESCROW_ADAPTERS,
  SIPA_BROADCASTER_ADAPTERS,
} from "./adapters/index.js"
import {
  currentClassId,
  resolveContractVersion,
  resolveDeployedVersion,
  resolveOxideTupleVersions,
} from "./contractVersions.js"
import { registerVendoredInstance } from "./registerVendoredInstance.js"

const RETIRED_TOKEN = "0x2afdcb5de9a6405140132a57b08a205447cb5a8f69f69c0409112fd214e52f20"
const RETIRED_BROADCASTER = "0x1b30d12f7efad3110effba6a034e430756463aed1d46c24aeae95c735333f38c"
const UNKNOWN_CLASS = "0x" + "ab".repeat(32)

beforeAll(() => {
  resetVendoredArtifacts()
  registerVendoredArtifacts(VENDORED_ARTIFACTS)
})

describe("resolveContractVersion", () => {
  it("resolves a vendored class with a known interface, loading the vendored artifact", async () => {
    const r = await resolveContractVersion("oxideToken", {
      classId: RETIRED_TOKEN.toUpperCase().replace("0X", "0x"),
      interfaceId: "oxide-token-v1",
    })
    expect(r).toMatchObject({
      supported: true,
      classId: RETIRED_TOKEN,
      interfaceId: "oxide-token-v1",
    })
    if (!r.supported) throw new Error()
    expect((await r.loadArtifact()).name).toBe("OxideToken")
  })

  it("resolves the build's own class through the current artifact", async () => {
    const classId = await currentClassId("sipaBroadcaster")
    const r = await resolveContractVersion("sipaBroadcaster", {
      classId,
      interfaceId: CURRENT_INTERFACE_IDS.sipaBroadcaster,
    })
    expect(r).toMatchObject({ supported: true, classId })
    if (!r.supported) throw new Error()
    expect((await r.loadArtifact()).name).toBe("SIPABroadcaster")
  })

  it("is unsupported with no-declaration when the deployment declares nothing", async () => {
    expect(await resolveContractVersion("oxideToken", undefined)).toEqual({
      supported: false,
      family: "oxideToken",
      reason: "no-declaration",
    })
  })

  it("is unsupported with unknown-interface before looking at the class", async () => {
    const r = await resolveContractVersion("oxideToken", {
      classId: RETIRED_TOKEN,
      interfaceId: "oxide-token-v9",
    })
    expect(r).toMatchObject({ supported: false, reason: "unknown-interface" })
  })

  it("is unsupported with no-artifact for a known interface on an unvendored class", async () => {
    const r = await resolveContractVersion("oxideToken", {
      classId: UNKNOWN_CLASS,
      interfaceId: "oxide-token-v1",
    })
    expect(r).toMatchObject({ supported: false, reason: "no-artifact", classId: UNKNOWN_CLASS })
  })

  it("refuses a vendored class declared under another family", async () => {
    const r = await resolveContractVersion("sipaBroadcaster", {
      classId: RETIRED_TOKEN,
      interfaceId: "sipa-broadcaster-v1",
    })
    expect(r).toMatchObject({ supported: false, reason: "no-artifact" })
  })

  it("resolves both oxide contracts of a tuple, each on its own declaration", async () => {
    const { token, broadcaster } = await resolveOxideTupleVersions({
      contracts: {
        l2Token: { classId: RETIRED_TOKEN, interfaceId: "oxide-token-v1" },
        l2SipaBroadcaster: { classId: RETIRED_BROADCASTER, interfaceId: "sipa-broadcaster-v1" },
      },
    } as never)
    expect(token).toMatchObject({ supported: true, classId: RETIRED_TOKEN })
    expect(broadcaster).toMatchObject({ supported: true, classId: RETIRED_BROADCASTER })
    const none = await resolveOxideTupleVersions({} as never)
    expect(none.token).toMatchObject({ supported: false, reason: "no-declaration" })
  })
})

describe("adapter tables", () => {
  it("cover every supported interface id of their family", () => {
    expect(Object.keys(OXIDE_TOKEN_ADAPTERS).sort()).toEqual(
      [...SUPPORTED_INTERFACE_IDS.oxideToken].sort(),
    )
    expect(Object.keys(SIPA_BROADCASTER_ADAPTERS).sort()).toEqual(
      [...SUPPORTED_INTERFACE_IDS.sipaBroadcaster].sort(),
    )
    expect(Object.keys(CLAIM_FPC_ADAPTERS).sort()).toEqual(
      [...SUPPORTED_INTERFACE_IDS.claimFpc].sort(),
    )
    expect(Object.keys(PAYLINK_ESCROW_ADAPTERS).sort()).toEqual(
      [...SUPPORTED_INTERFACE_IDS.paylinkDirect, ...SUPPORTED_INTERFACE_IDS.paylinkEmail].sort(),
    )
  })
})

describe("resolveDeployedVersion", () => {
  const deployed = (classId: string) => ({
    getContract: vi.fn(async () => ({ currentContractClassId: { toString: () => classId } })),
  })
  const address = { toString: () => "0x" + "22".repeat(32) } as never

  it("resolves a retired class from the chain to its vendored version", async () => {
    const r = await resolveDeployedVersion("oxideToken", deployed(RETIRED_TOKEN), address)
    expect(r.supported && r.interfaceId).toBe("oxide-token-v1")
  })

  it("resolves this build's own class to the current interface", async () => {
    const r = await resolveDeployedVersion(
      "oxideToken",
      deployed(await currentClassId("oxideToken")),
      address,
    )
    expect(r.supported && r.interfaceId).toBe(CURRENT_INTERFACE_IDS.oxideToken)
  })

  it("is unsupported for a class this build does not carry, and for an undeployed address", async () => {
    expect(
      await resolveDeployedVersion("oxideToken", deployed(UNKNOWN_CLASS), address),
    ).toMatchObject({
      supported: false,
      reason: "no-artifact",
    })
    const empty = { getContract: vi.fn(async () => undefined) }
    expect(await resolveDeployedVersion("oxideToken", empty, address)).toMatchObject({
      supported: false,
    })
  })

  it("refuses a vendored class of another family", async () => {
    const r = await resolveDeployedVersion("sipaBroadcaster", deployed(RETIRED_TOKEN), address)
    expect(r.supported).toBe(false)
  })
})

describe("registerVendoredInstance", () => {
  const version = {
    supported: true as const,
    family: "oxideToken" as const,
    classId: RETIRED_TOKEN,
    interfaceId: "oxide-token-v1",
    loadArtifact: vi.fn(async () => ({ name: "OxideToken", functions: [] } as never)),
  }
  const instanceOf = (classId: string) => ({
    address: { toString: () => "0x" + "11".repeat(32) },
    currentContractClassId: { toString: () => classId },
  })
  const pxe = () => ({
    registerContractClass: vi.fn(async () => undefined),
    registerContract: vi.fn(async () => undefined),
  })

  it("registers class then instance when the chain runs the declared class", async () => {
    const p = pxe()
    const node = { getContract: vi.fn(async () => instanceOf(RETIRED_TOKEN) as never) }
    const r = await registerVendoredInstance({ pxe: p, node }, {} as never, version)
    expect(r.ok).toBe(true)
    expect(p.registerContractClass).toHaveBeenCalledOnce()
    expect(p.registerContract).toHaveBeenCalledOnce()
  })

  it("registers nothing and reports the on-chain class when it differs from the declaration", async () => {
    const p = pxe()
    const node = { getContract: vi.fn(async () => instanceOf(UNKNOWN_CLASS) as never) }
    const r = await registerVendoredInstance({ pxe: p, node }, {} as never, version)
    expect(r).toEqual({ ok: false, reason: "class-mismatch", onChainClassId: UNKNOWN_CLASS })
    expect(p.registerContractClass).not.toHaveBeenCalled()
    expect(p.registerContract).not.toHaveBeenCalled()
  })

  it("reports an undeployed address without registering", async () => {
    const p = pxe()
    const node = { getContract: vi.fn(async () => undefined) }
    expect(await registerVendoredInstance({ pxe: p, node }, {} as never, version)).toEqual({
      ok: false,
      reason: "not-deployed",
    })
    expect(p.registerContractClass).not.toHaveBeenCalled()
  })
})
