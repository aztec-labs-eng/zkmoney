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

// The adapter takes only the resolver: there is structurally no contact-cache
// fast path anymore (a stale cached tag can never vouch for a sender), and the
// gateway TagService param died with the ens-gateway cutover.
function makeAdapter(resolveTag: (tag: string) => Promise<RegistryTagResolution>) {
  return { adapter: new TagForwardResolverAdapter(resolveTag) }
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

})
