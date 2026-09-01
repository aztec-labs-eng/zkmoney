import { describe, expect, it } from "vitest"

import {
  TagValidationError,
  type RegistryTagResolution,
} from "../../src/core/services/RegistryTagResolver"
import { createClaimedTagVerifier } from "../../src/xmtp/tagForwardResolver"

const SENDER = "0xAbCdef0000000000000000000000000000001234"
const L2 = "0x" + "11".repeat(32)

function resolved(
  over: Partial<Extract<RegistryTagResolution, { status: "resolved" }>> = {},
): RegistryTagResolution {
  return {
    status: "resolved",
    l2Address: L2,
    rollupId: "aztec-dev",
    sipaStealthPublicKey: { x: 1n, y: 2n },
    xmtpAddress: SENDER,
    ...over,
  }
}

describe("createClaimedTagVerifier", () => {
  it("accepts a tag whose published XMTP binding matches the sender", async () => {
    const verify = createClaimedTagVerifier(async () => resolved())
    expect(await verify("Bob", SENDER.toLowerCase())).toEqual({ tag: "bob", l2: L2 })
  })

  it("returns null for a binding mismatch, unpublished XMTP, or unknown tag", async () => {
    const mismatch = createClaimedTagVerifier(async () =>
      resolved({ xmtpAddress: "0x" + "22".repeat(20) }),
    )
    expect(await mismatch("bob", SENDER)).toBeNull()

    const unpublished = createClaimedTagVerifier(async () => resolved({ xmtpAddress: null }))
    expect(await unpublished("bob", SENDER)).toBeNull()

    const missing = createClaimedTagVerifier(async () => ({ status: "notFound" }))
    expect(await missing("ghost", SENDER)).toBeNull()
  })

  it("maps TagValidationError to null and rethrows transport failures", async () => {
    const invalid = createClaimedTagVerifier(async () => {
      throw new TagValidationError("bad tag")
    })
    expect(await invalid("BAD!", SENDER)).toBeNull()

    const down = createClaimedTagVerifier(async () => {
      throw new Error("registry unreachable")
    })
    await expect(down("bob", SENDER)).rejects.toThrow("registry unreachable")
  })
})
