import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Hex } from "viem"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { deriveBootstrapKey, WalletError } from "@obsidion/front-core"
import {
  claimPastUser,
  PastUserAlreadyUsedError,
} from "@obsidion/wallet-features/flows/registration/pastUserClaim"

const SECRET = new Fr(7n)
const OWNER = deriveBootstrapKey(SECRET).address.toLowerCase()

describe("claimPastUser", () => {
  const proved = { proof: "0xaa" as Hex, publicInputs: ["0x1", "0x2", "0x3", "0x4"] }
  const prove = vi.fn()
  const claim = vi.fn()
  const deps = () => ({
    keys: { secretKey: SECRET },
    accountService: { claimPastUser: claim },
    prove,
  })
  beforeEach(() => {
    prove.mockReset().mockResolvedValue({ listed: true, ...proved })
    claim.mockReset().mockResolvedValue({ status: "created" })
  })

  it("proves for this account's bootstrap key and submits only the proof", async () => {
    await expect(claimPastUser("0x5151", deps())).resolves.toBe(true)
    expect(prove).toHaveBeenCalledWith({ signature: "0x5151", owner: OWNER })
    expect(claim).toHaveBeenCalledWith(proved)
  })

  it("spends nothing when the old wallet is off the list", async () => {
    prove.mockResolvedValue({ listed: false })
    await expect(claimPastUser("0x5151", deps())).resolves.toBe(false)
    expect(claim).not.toHaveBeenCalled()
  })

  it("reports a nullifier that was already spent", async () => {
    claim.mockRejectedValue(
      new WalletError("accountService.refused", "past_user_claimed", {
        data: { status: "409", error: "past_user_claimed" },
      }),
    )
    await expect(claimPastUser("0x5151", deps())).rejects.toBeInstanceOf(PastUserAlreadyUsedError)
  })
})
