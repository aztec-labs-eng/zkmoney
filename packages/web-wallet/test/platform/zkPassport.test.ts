// @vitest-environment node
/** What the browser's zkPassport request asks for, and which open request it takes up again. */
import { beforeEach, describe, expect, it } from "vitest"
import { NullifierType } from "@zkpassport/sdk"
import { Network } from "@obsidion/core/constants"
import type { CredentialPolicy } from "@obsidion/sdk"
import { browserZkPassport, type LoadZkPassportSdk } from "../../src/platform/zkPassport"

const ACCOUNT = `0x${"0b".repeat(32)}`
const OTHER = `0x${"0c".repeat(32)}`

const opened = {
  options: [] as Record<string, unknown>[],
  queries: [] as Record<string, unknown>[],
}

// The SDK's own query builder, with no bridge behind the request.
const loadSdk = async () => {
  const sdk = await import("@zkpassport/sdk")
  type KeyPair = { privateKey: Uint8Array; publicKey: Uint8Array }
  class ZKPassport {
    private keys?: KeyPair
    async request(options: Record<string, unknown>) {
      const fresh = opened.options.push(options)
      const keys = (options.keyPairOverride as KeyPair | undefined) ?? {
        privateKey: new Uint8Array(32).fill(fresh),
        publicKey: new Uint8Array(33).fill(fresh),
      }
      this.keys = keys
      const builder = sdk.createOfflineQuery()
      const done = builder.done.bind(builder)
      const on = () => {}
      return Object.assign(builder, {
        done: () => {
          opened.queries.push(done().query as Record<string, unknown>)
          return {
            // As the SDK's, the link names the request by its public key.
            url: `https://zkpassport.id/r?p=${keys.publicKey.join("")}`,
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
    getRequestKeyPair = () => this.keys
    cancelRequest = () => {}
  }
  return { ...sdk, ZKPassport }
}

const POLICY: CredentialPolicy = {
  credentials: `0x${"0e".repeat(32)}`,
  policyId: "7",
  termsVersion: 0,
  scope: `0x${"07".padStart(64, "0")}`,
  enforceUniqueness: true,
  requirements: {
    minimumAge: 0,
    sanctions: "strict",
    faceMatch: "strict",
    methods: ["chip"],
    includedCountries: [],
    excludedCountries: ["PRK"],
  },
}

const open = (policy = POLICY, resume?: string, account = ACCOUNT, devMode = true) =>
  browserZkPassport(Network.TESTNET, loadSdk as unknown as LoadZkPassportSdk).open(
    {
      account,
      policy,
      domain: "zk.money",
      devMode,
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
        faceMatch: "strict",
        methods: ["governmentSigned"],
        includedCountries: [],
        excludedCountries: [],
      },
      [1],
      { bind, facematch: { mode: "strict" } },
    ],
  ] satisfies [CredentialPolicy["requirements"], number[], object][])(
    "asks for exactly what the policy requires",
    async (requirements, allowedVerificationMethods, query) => {
      await open({ ...POLICY, requirements })
      expect(opened.options).toMatchObject([{ scope: POLICY.scope, allowedVerificationMethods }])
      expect(opened.queries).toEqual([query])
    },
  )

  it("asks for a proof that the evaluator still takes when the credential is issued", async () => {
    await open()
    // The evaluator refuses a proof a day old.
    expect(opened.options[0]!.validity).toBeLessThan(24 * 60 * 60)
  })

  it("asks for an identifier only under the one-account rule", async () => {
    await open()
    const requirements = { ...POLICY.requirements, faceMatch: "none" } as const
    await open({ ...POLICY, enforceUniqueness: false, requirements }, undefined, ACCOUNT, false)
    expect(opened.options).toMatchObject([
      { uniqueIdentifierType: NullifierType.SALTED },
      { uniqueIdentifierType: NullifierType.NONE },
    ])
  })

  it.each([
    ["none", true],
    ["regular", false],
  ] as const)(
    "refuses the one-account rule with face match %s, dev mode %s, before a request opens",
    async (faceMatch, devMode) => {
      const requirements = { ...POLICY.requirements, faceMatch }
      await expect(
        open({ ...POLICY, requirements }, undefined, ACCOUNT, devMode),
      ).rejects.toMatchObject({ code: "config.invalid" })
      expect(opened.options).toEqual([])
    },
  )

  it("takes an open request up again only for the same account, policy and terms", async () => {
    const { url, resume } = await open()
    const resumed = async (policy?: CredentialPolicy, account?: string) =>
      (await open(policy, resume, account)).url === url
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
