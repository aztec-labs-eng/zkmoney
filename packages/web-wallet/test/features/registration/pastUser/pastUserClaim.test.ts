import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Hex } from "viem"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { deriveBootstrapKey, WalletError } from "@obsidion/front-core"
import { claimPastUser } from "@obsidion/wallet-features/flows/registration/pastUserClaim"

const SECRET = new Fr(7n)
const OWNER = deriveBootstrapKey(SECRET).address.toLowerCase()

describe("claimPastUser", () => {
  const proved = { proof: "0xaa" as Hex, publicInputs: ["0x1", "0x2", "0x3", "0x4"] }
  const prove = vi.fn()
  const claim = vi.fn()
  const link = vi.fn()
  const deps = () => ({
    keys: { secretKey: SECRET },
    accountService: { claimPastUser: claim, pastUserLink: link },
    prove,
  })
  const SPENT = new WalletError("accountService.refused", "past_user_claimed", {
    data: { status: "409", error: "past_user_claimed" },
  })
  beforeEach(() => {
    prove.mockReset().mockResolvedValue({ listed: true, ...proved })
    claim.mockReset().mockResolvedValue({ status: "created" })
    link.mockReset().mockResolvedValue({})
  })

  it("proves for this account's bootstrap key and submits only the proof", async () => {
    await expect(claimPastUser("0x5151", deps())).resolves.toEqual({ listed: true, spent: false })
    expect(prove).toHaveBeenCalledWith({ signature: "0x5151", owner: OWNER })
    expect(claim).toHaveBeenCalledWith(proved)
    expect(link).toHaveBeenCalledWith({ signature: "0x5151" })
  })

  it("spends nothing when the old wallet is off the list", async () => {
    prove.mockResolvedValue({ listed: false })
    await expect(claimPastUser("0x5151", deps())).resolves.toEqual({ listed: false })
    expect(claim).not.toHaveBeenCalled()
  })

  it("hands back the address's paylink, even when the signature was spent before", async () => {
    link.mockResolvedValue({ link: "https://wallet.zk.money/link#abc" })
    await expect(claimPastUser("0x5151", deps())).resolves.toEqual({
      listed: true,
      spent: false,
      fragment: "abc",
    })
    claim.mockRejectedValue(SPENT)
    await expect(claimPastUser("0x5151", deps())).resolves.toEqual({
      listed: true,
      spent: true,
      fragment: "abc",
    })
  })

  it("keeps a repeat claim's free tag, whatever the link says of the proof", async () => {
    link.mockResolvedValue({ link: "https://wallet.zk.money/link#abc", spent: true })
    claim.mockResolvedValue({ status: "repeat" })
    await expect(claimPastUser("0x5151", deps())).resolves.toEqual({
      listed: true,
      spent: false,
      fragment: "abc",
    })
  })

  it("still claims when the link is unread, and fails a spent claim it cannot tell", async () => {
    link.mockRejectedValue(new Error("offline"))
    await expect(claimPastUser("0x5151", deps())).resolves.toEqual({
      listed: true,
      spent: false,
      linkUnread: true,
    })
    claim.mockRejectedValue(SPENT)
    await expect(claimPastUser("0x5151", deps())).rejects.toMatchObject({
      code: "pastUser.linkUnread",
    })
  })

  it("reports a nullifier that was already spent, when the address holds no link", async () => {
    claim.mockRejectedValue(SPENT)
    await expect(claimPastUser("0x5151", deps())).rejects.toMatchObject({
      code: "pastUser.alreadyUsed",
    })
  })
})
