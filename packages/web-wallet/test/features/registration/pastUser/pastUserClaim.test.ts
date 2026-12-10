import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Hex } from "viem"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { deriveBootstrapKey, WalletError } from "@obsidion/front-core"
import {
  claimPastUser,
  pastUserLink,
} from "@obsidion/wallet-features/flows/registration/pastUserClaim"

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

  it("proves for this account's bootstrap key, submits only the proof, and reads the link with the signature", async () => {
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

  const LINK = { link: "https://wallet.zk.money/link#abc" }
  const OFFLINE = new Error("offline")
  const CREATED = { status: "created" }
  it.each([
    ["a link", LINK, CREATED, { resolves: { listed: true, spent: false, fragment: "abc" } }],
    [
      "a link on a spent proof",
      LINK,
      SPENT,
      { resolves: { listed: true, spent: true, fragment: "abc" } },
    ],
    // A repeat claim keeps its free tag, whatever the link says of the proof.
    [
      "a link the proof spent, claimed again",
      { ...LINK, spent: true },
      { status: "repeat" },
      { resolves: { listed: true, spent: false, fragment: "abc" } },
    ],
    [
      "an unread link",
      OFFLINE,
      CREATED,
      { resolves: { listed: true, spent: false, linkUnread: true } },
    ],
    ["an unread link on a spent proof", OFFLINE, SPENT, { rejects: "pastUser.linkUnread" }],
    ["no link on a spent proof", {}, SPENT, { rejects: "pastUser.alreadyUsed" }],
  ])("on %s answers what the check earned", async (_, linkAnswer, claimAnswer, expected) => {
    if (linkAnswer instanceof Error) link.mockRejectedValue(linkAnswer)
    else link.mockResolvedValue(linkAnswer)
    if (claimAnswer instanceof Error) claim.mockRejectedValue(claimAnswer)
    else claim.mockResolvedValue(claimAnswer)
    const claimed = claimPastUser("0x5151", deps())
    if ("rejects" in expected)
      await expect(claimed).rejects.toMatchObject({ code: expected.rejects })
    else await expect(claimed).resolves.toEqual(expected.resolves)
  })
})

const NOT_LISTED = new WalletError("accountService.refused", "past_user_not_listed", {
  data: { status: "404", error: "past_user_not_listed" },
})

describe("pastUserLink", () => {
  it.each([
    [
      "reads the link with the plain signature, spending nothing",
      { link: "https://wallet.zk.money/link#abc", spent: true },
      { listed: true, fragment: "abc", spent: true },
    ],
    ["ends unlisted when the service refuses the signer", NOT_LISTED, { listed: false }],
    [
      "answers the link unread when the read fails",
      new Error("offline"),
      { listed: true, linkUnread: true },
    ],
  ])("%s", async (_, answer, expected) => {
    const link = vi.fn()
    if (answer instanceof Error) link.mockRejectedValue(answer)
    else link.mockResolvedValue(answer)
    await expect(pastUserLink({ pastUserLink: link }, "0x5151")).resolves.toEqual(expected)
  })
})
