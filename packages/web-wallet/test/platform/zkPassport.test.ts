// @vitest-environment node
/** What the browser's zkPassport request asks for, and which open request it takes up again. */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { Network } from "@obsidion/core/constants"
import type { CredentialPolicy } from "@obsidion/sdk"
import { browserZkPassport } from "../../src/platform/zkPassport"

const ACCOUNT = `0x${"0b".repeat(32)}`
const OTHER = `0x${"0c".repeat(32)}`
const KEYS = { privateKey: new Uint8Array(32).fill(1), publicKey: new Uint8Array(33).fill(2) }

const opened = vi.hoisted(() => ({
  options: [] as Record<string, unknown>[],
  queries: [] as Record<string, unknown>[],
}))

// The SDK's own query builder, with no bridge behind the request.
vi.mock("@zkpassport/sdk", async (load) => {
  const sdk = await load<typeof import("@zkpassport/sdk")>()
  class ZKPassport {
    async request(options: Record<string, unknown>) {
      opened.options.push(options)
      const builder = sdk.createOfflineQuery()
      const done = builder.done.bind(builder)
      const on = () => {}
      return Object.assign(builder, {
        done: () => {
          opened.queries.push(done().query as Record<string, unknown>)
          return {
            url: "https://zkpassport.id/r",
            requestId: "request",
            onRequestReceived: on,
            onGeneratingProof: on,
            onProofGenerated: on,
            onReject: on,
            onError: on,
          }
        },
      })
    }
    getRequestKeyPair = () => KEYS
    cancelRequest = () => {}
  }
  return { ...sdk, ZKPassport }
})

const POLICY: CredentialPolicy = {
  credentials: `0x${"0e".repeat(32)}`,
  policyId: "7",
  termsVersion: 0,
  scope: `0x${"07".padStart(64, "0")}`,
  requirements: {
    minimumAge: 0,
    sanctions: "strict",
    faceMatch: "strict",
    methods: ["chip"],
    includedCountries: [],
    excludedCountries: ["PRK"],
  },
}

const open = (policy = POLICY, resume?: string, account = ACCOUNT) =>
  browserZkPassport(Network.TESTNET).open(
    {
      account,
      policy,
      domain: "zk.money",
      devMode: true,
      name: "zk.money",
      purpose: "verify",
      resume,
    },
    new AbortController().signal,
  )

beforeEach(() => {
  opened.options.length = 0
  opened.queries.length = 0
})

describe("browserZkPassport", () => {
  const bind = { user_address: ACCOUNT, chain: "aztec_testnet" }
  it.each([
    [
      POLICY.requirements,
      [100],
      {
        bind,
        sanctions: { countries: "all", lists: "all", strict: true },
        facematch: { mode: "strict" },
        nationality: { out: ["PRK"] },
      },
    ],
    [
      {
        minimumAge: 18,
        sanctions: "normal",
        faceMatch: "regular",
        methods: ["chip", "aadhaar"],
        includedCountries: ["DEU"],
        excludedCountries: [],
      },
      [100, 101],
      {
        bind,
        age: { gte: 18 },
        sanctions: { countries: "all", lists: "all", strict: false },
        facematch: { mode: "regular" },
        nationality: { in: ["DEU"] },
      },
    ],
    [
      {
        minimumAge: 0,
        sanctions: "none",
        faceMatch: "none",
        methods: ["governmentSigned"],
        includedCountries: [],
        excludedCountries: [],
      },
      [1],
      { bind },
    ],
  ] satisfies [CredentialPolicy["requirements"], number[], object][])(
    "asks for exactly what the policy requires",
    async (requirements, allowedVerificationMethods, query) => {
      await open({ ...POLICY, requirements })
      expect(opened.options).toMatchObject([{ scope: POLICY.scope, allowedVerificationMethods }])
      expect(opened.queries).toEqual([query])
    },
  )

  it("takes an open request up again only for the same account, policy and terms", async () => {
    const { resume } = await open()
    const resumed = async (policy?: CredentialPolicy, account?: string) => {
      await open(policy, resume, account)
      return "keyPairOverride" in opened.options.at(-1)!
    }
    expect(await resumed()).toBe(true)
    expect(await resumed(POLICY, OTHER)).toBe(false)
    for (const changed of [
      { credentials: OTHER },
      { policyId: "8" },
      { termsVersion: 1 },
      { scope: OTHER },
    ])
      expect(await resumed({ ...POLICY, ...changed })).toBe(false)
  })
})
