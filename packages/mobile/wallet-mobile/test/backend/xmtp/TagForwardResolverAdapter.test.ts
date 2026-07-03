import { describe, expect, it, vi } from "vitest"
import { TagValidationError, type RegistryTagResolution } from "@obsidion/front-core"

// Stub the shared helper so importing the adapter doesn't drag config.ts / viem
// / wallet-config into the test; every case injects its own resolver instead.
vi.mock("../../../src/platform/oxide/registryTagResolution", () => ({
  resolveTagViaRegistry: vi.fn(),
}))

import { TagForwardResolverAdapter } from "../../../src/backend/xmtp/TagForwardResolverAdapter"

const SENDER_L2 = "0x00000000000000000000000000000000000000000000000000000000a11ce555"

function resolved(l2Address: string): RegistryTagResolution {
  return {
    status: "resolved",
    l2Address,
    rollupId: "1",
    sipaStealthPublicKey: { x: 1n, y: 2n },
    xmtpAddress: null,
  }
}

// The adapter's first two constructor args are retained only for the frozen
// XmtpInboxReceiverDriverMount construction; resolution never touches them. A
// ContactStorage stub whose findByTag would hand back a STALE address lets a
// test prove the local-first cache fast path is gone.
function makeAdapter(resolveTag: (tag: string) => Promise<RegistryTagResolution>) {
  const findByTag = vi.fn(async () => ({
    address: "0xstale-cached-address",
    addressKind: "aztec-l2",
  }))
  type Args = ConstructorParameters<typeof TagForwardResolverAdapter>
  const contactStorage = { findByTag } as unknown as Args[0]
  const tagService = {} as unknown as Args[1]
  const adapter = new TagForwardResolverAdapter(contactStorage, tagService, resolveTag)
  return { adapter, findByTag }
}

describe("TagForwardResolverAdapter", () => {
  it("narrows a resolved record to { l2Address }", async () => {
    const { adapter } = makeAdapter(async () => resolved(SENDER_L2))
    expect(await adapter.resolveL2("alice")).toEqual({ l2Address: SENDER_L2 })
  })

  it("narrows notFound to null (permanent reject — unregistered tag)", async () => {
    const { adapter } = makeAdapter(async () => ({ status: "notFound" }))
    expect(await adapter.resolveL2("nobody")).toBeNull()
  })

  it("narrows staleRollup to null (permanent reject — legacy-404 parity)", async () => {
    const { adapter } = makeAdapter(async () => ({ status: "staleRollup" }))
    expect(await adapter.resolveL2("olduser")).toBeNull()
  })

  it("rethrows a transport error so the receiver defers and retries", async () => {
    const boom = new Error("RPC 503")
    const { adapter } = makeAdapter(async () => {
      throw boom
    })
    await expect(adapter.resolveL2("alice")).rejects.toBe(boom)
  })

  it("maps TagValidationError to null (an invalid claimed tag is a permanent reject)", async () => {
    const { adapter } = makeAdapter(async () => {
      throw new TagValidationError("bad tag")
    })
    expect(await adapter.resolveL2("../evil")).toBeNull()
  })

  it("never consults the contact cache — a stale cached tag cannot vouch; the Registry wins", async () => {
    const { adapter, findByTag } = makeAdapter(async () => resolved(SENDER_L2))
    const result = await adapter.resolveL2("alice")
    expect(result).toEqual({ l2Address: SENDER_L2 })
    expect(findByTag).not.toHaveBeenCalled()
  })
})
