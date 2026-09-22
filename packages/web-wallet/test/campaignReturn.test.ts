/**
 * The way back to the waitlist, signed in: the campaign challenges the wallet with a SIWE message,
 * the bootstrap key signs it, and the signature rides to the campaign in the URL fragment.
 */
import { verifyMessage } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ campaignUrl: "https://launch.test.invalid" }))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ campaignUrl: h.campaignUrl }) }))

import { campaignSignInUrl } from "../src/features/identity/campaignReturn"

const bootstrap = privateKeyToAccount(`0x${"11".repeat(32)}`)
const challenge = (address: string) =>
  `launch.test.invalid wants you to sign in with your Ethereum account:\n${address}\n\nReserve a zk.money name.\n\nURI: https://launch.test.invalid\nVersion: 1\nChain ID: 1\nNonce: n1\nIssued At: 2026-09-22T00:00:00.000Z`
const fetchMock = vi.fn()
const answers = (body: unknown, status = 200) =>
  fetchMock.mockResolvedValueOnce({ ok: status < 400, status, json: async () => body })

beforeEach(() => {
  h.campaignUrl = "https://launch.test.invalid"
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

describe("campaignSignInUrl", () => {
  it("signs the campaign's challenge and hands the proof over in the fragment", async () => {
    answers({ message: challenge(bootstrap.address) })
    const url = new URL(await campaignSignInUrl(bootstrap))

    expect(fetchMock).toHaveBeenCalledWith(
      "https://launch.test.invalid/api/session/challenge",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ address: bootstrap.address }),
      }),
    )
    expect(url.origin).toBe("https://launch.test.invalid")
    expect(url.pathname).toBe("/")
    expect(url.search).toBe("")
    const proof = new URLSearchParams(url.hash.slice(1))
    expect(proof.get("wallet-signin")).toBe("1")
    expect(proof.get("address")).toBe(bootstrap.address)
    expect(proof.get("message")).toBe(challenge(bootstrap.address))
    expect(
      await verifyMessage({
        address: bootstrap.address,
        message: proof.get("message")!,
        signature: proof.get("signature") as `0x${string}`,
      }),
    ).toBe(true)
  })

  it("asks once for a campaign URL that ends in a slash", async () => {
    h.campaignUrl = "https://launch.test.invalid/"
    answers({ message: challenge(bootstrap.address) })
    expect(await campaignSignInUrl(bootstrap)).toMatch(
      /^https:\/\/launch\.test\.invalid\/#wallet-signin=1&/,
    )
    expect(fetchMock.mock.calls[0]![0]).toBe("https://launch.test.invalid/api/session/challenge")
  })

  it("signs nothing but a sign-in in its own name", async () => {
    const other = privateKeyToAccount(`0x${"22".repeat(32)}`)
    const signMessage = vi.fn(bootstrap.signMessage)
    const key = { address: bootstrap.address, signMessage }
    answers({ message: challenge(other.address) })
    await expect(campaignSignInUrl(key)).rejects.toThrow(/not a sign-in for this key/)
    answers({ message: `Approve this transfer\n${bootstrap.address}` })
    await expect(campaignSignInUrl(key)).rejects.toThrow(/not a sign-in for this key/)
    answers({})
    await expect(campaignSignInUrl(key)).rejects.toThrow(/no message/)
    expect(signMessage).not.toHaveBeenCalled()
  })

  it("an unreachable campaign, or one that refuses, is an error rather than a link", async () => {
    answers({}, 503)
    await expect(campaignSignInUrl(bootstrap)).rejects.toThrow(/503/)
    fetchMock.mockRejectedValueOnce(new Error("offline"))
    await expect(campaignSignInUrl(bootstrap)).rejects.toThrow(/offline/)
    h.campaignUrl = ""
    await expect(campaignSignInUrl(bootstrap)).rejects.toThrow(/No campaign/)
  })
})
