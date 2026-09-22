// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { isJoined } from "../src/mocks"
import { hasCurrentCampaignSession } from "../src/registration/campaignSession"
import {
  completeWalletSignIn,
  readWalletSignIn,
  stripWalletSignIn,
  type WalletSignInProof,
} from "../src/walletSignIn"

const ADDRESS = "0xE0A0000000000000000000000000000000000001"
const SIGNATURE = `0x${"ab".repeat(65)}`
const MESSAGE = `launch.test.invalid wants you to sign in with your Ethereum account:\n${ADDRESS}\n\nReserve a zk.money name.\n\nURI: https://launch.test.invalid\nVersion: 1\nChain ID: 1\nNonce: n1\nIssued At: 2026-09-22T00:00:00.000Z`
const proof: WalletSignInProof = { address: ADDRESS, message: MESSAGE, signature: SIGNATURE }
const fragment = () =>
  `#${new URLSearchParams({
    "wallet-signin": "1",
    "address": ADDRESS,
    "message": MESSAGE,
    "signature": SIGNATURE,
  })}`

beforeEach(() => localStorage.clear())
afterEach(() => vi.unstubAllGlobals())

describe("reading the wallet's sign-in proof", () => {
  it("parses the fragment the wallet builds, newlines included", () => {
    expect(readWalletSignIn(fragment())).toEqual(proof)
  })

  it("reads nothing without the marker or with malformed material", () => {
    expect(readWalletSignIn("")).toBeNull()
    expect(readWalletSignIn("#x")).toBeNull()
    expect(
      readWalletSignIn(
        `#${new URLSearchParams({ address: ADDRESS, message: MESSAGE, signature: SIGNATURE })}`,
      ),
    ).toBeNull()
    expect(
      readWalletSignIn(
        `#${new URLSearchParams({
          "wallet-signin": "1",
          "address": "alice",
          "message": MESSAGE,
          "signature": SIGNATURE,
        })}`,
      ),
    ).toBeNull()
    expect(
      readWalletSignIn(
        `#${new URLSearchParams({
          "wallet-signin": "1",
          "address": ADDRESS,
          "message": MESSAGE,
          "signature": "0x12",
        })}`,
      ),
    ).toBeNull()
    expect(
      readWalletSignIn(
        `#${new URLSearchParams({
          "wallet-signin": "1",
          "address": ADDRESS,
          "message": "",
          "signature": SIGNATURE,
        })}`,
      ),
    ).toBeNull()
  })

  it("stripping drops the fragment and keeps the rest of the URL", () => {
    window.history.replaceState(null, "", `/?invite=abc${fragment()}`)
    stripWalletSignIn()
    expect(window.location.hash).toBe("")
    expect(window.location.search).toBe("?invite=abc")
  })
})

describe("completing the wallet's sign-in", () => {
  it("verifies the proof through Better Auth and marks the session", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    expect(await completeWalletSignIn(proof)).toBe("done")

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe("/api/auth/siwe/verify")
    expect(JSON.parse(init.body as string)).toEqual({
      message: MESSAGE,
      signature: SIGNATURE,
      walletAddress: ADDRESS,
      chainId: 1,
    })
    expect(hasCurrentCampaignSession()).toBe(true)
    expect(isJoined()).toBe(true)
  })

  it("a refused nonce is an expired link, with nothing marked", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 401 })),
    )
    expect(await completeWalletSignIn(proof)).toBe("expired")
    expect(hasCurrentCampaignSession()).toBe(false)
    expect(isJoined()).toBe(false)
  })

  it("any other error, or no answer, is a failure with nothing marked", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 503 })),
    )
    expect(await completeWalletSignIn(proof)).toBe("failed")
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline")
      }),
    )
    expect(await completeWalletSignIn(proof)).toBe("failed")
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: { signal: AbortSignal }) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal.addEventListener("abort", () => reject(new Error("aborted")))
          }),
      ),
    )
    expect(await completeWalletSignIn(proof, { timeoutMs: 20 })).toBe("failed")
    expect(hasCurrentCampaignSession()).toBe(false)
    expect(isJoined()).toBe(false)
  })
})
