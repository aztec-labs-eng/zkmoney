/**
 * The two ways back to the campaign: signed out of it, and — for a campaign-opened sign-in that
 * found a nameless account — signed into it, with the bootstrap key's proof over the campaign's
 * intent riding the fragment.
 */
import { CAMPAIGN_SESSION_PREIMAGE_PREFIX } from "@obsidion/core/constants"
import { recoverMessageAddress } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ campaignUrl: "" }))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ campaignUrl: h.campaignUrl }) }))

import {
  campaignSessionPreimage,
  campaignSignInState,
  campaignSignedInUrl,
  campaignSignedOutUrl,
} from "../src/features/identity/campaignReturn"

const STATE = "c2lnbi1pbi1pbnRlbnQtc3RhdGUtMzItYnl0ZXM"
const bootstrap = privateKeyToAccount(`0x${"11".repeat(32)}`)

const decode = (fragment: string) => {
  const encoded = new URLSearchParams(fragment).get("signin")!
  const padded = encoded
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(encoded.length / 4) * 4, "=")
  return JSON.parse(atob(padded)) as {
    address: string
    state: string
    timestamp: number
    signature: `0x${string}`
  }
}

beforeEach(() => {
  h.campaignUrl = "https://launch.test.invalid"
})

describe("campaignSignInState", () => {
  it("reads only a well-formed intent", () => {
    expect(campaignSignInState(new URLSearchParams(`campaign=${STATE}`))).toBe(STATE)
    expect(campaignSignInState(new URLSearchParams("campaign=1"))).toBeUndefined()
    expect(
      campaignSignInState(new URLSearchParams("campaign=has%20space%20in%20it%20abcdef")),
    ).toBeUndefined()
    expect(campaignSignInState(new URLSearchParams("handle=alice"))).toBeUndefined()
  })
})

describe("campaignSessionPreimage", () => {
  it("is the campaign's bytes: prefix, lowercased address, state, timestamp", () => {
    expect(
      campaignSessionPreimage("0xABCDEF0000000000000000000000000000000001", STATE, 1700000000),
    ).toBe(
      `${CAMPAIGN_SESSION_PREIMAGE_PREFIX}0xabcdef0000000000000000000000000000000001:${STATE}:1700000000`,
    )
    expect(CAMPAIGN_SESSION_PREIMAGE_PREFIX).toBe("OBSIDION_CAMPAIGN_AUTH_V1:SESSION:")
  })
})

describe("campaignSignedInUrl", () => {
  it("carries a proof the campaign can recover to the bootstrap key, in the fragment only", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_500)
    try {
      const url = new URL(await campaignSignedInUrl(bootstrap, STATE))
      expect(url.origin + url.pathname + url.search).toBe("https://launch.test.invalid/")
      const proof = decode(url.hash.slice(1))
      expect(proof).toMatchObject({
        address: bootstrap.address,
        state: STATE,
        timestamp: 1_700_000_000,
      })
      const recovered = await recoverMessageAddress({
        message: campaignSessionPreimage(proof.address, proof.state, proof.timestamp),
        signature: proof.signature,
      })
      expect(recovered).toBe(bootstrap.address)
    } finally {
      vi.useRealTimers()
    }
  })

  it("asks once for a campaign URL that ends in a slash, and is empty with no campaign", async () => {
    h.campaignUrl = "https://launch.test.invalid/"
    expect(
      (await campaignSignedInUrl(bootstrap, STATE)).startsWith(
        "https://launch.test.invalid/#signin=",
      ),
    ).toBe(true)
    h.campaignUrl = ""
    expect(await campaignSignedInUrl(bootstrap, STATE)).toBe("")
    expect(campaignSignedOutUrl()).toBe("")
  })
})
