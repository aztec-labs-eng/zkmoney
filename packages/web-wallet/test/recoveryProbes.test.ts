// @vitest-environment node
import { Fr } from "@aztec/aztec.js/fields"
import { describe, expect, it, vi } from "vitest"
import type { ResolvedMsk } from "@obsidion/front-core"
import type { PrivateKeyAccount } from "viem/accounts"
import type { AdmissionCheck } from "../src/features/identity/admission"

const h = vi.hoisted(() => ({
  tuple: {
    registry: "0x00000000000000000000000000000000000000e4",
    accountFactory: "0x00000000000000000000000000000000000000e5",
  } as Record<string, string>,
}))

vi.mock("../src/config/oxideTuple", () => ({
  getOxideTuple: vi.fn(async () => h.tuple),
  l1PublicClient: () => ({ readContract: vi.fn() }),
  requireTupleField: (tuple: Record<string, string>, key: string) => {
    const value = tuple[key]
    if (!value) throw new Error(`missing ${key}`)
    return value
  },
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  resolveOxideAccountFactory: () => h.tuple.accountFactory,
}))
vi.mock("../src/features/identity/admission", () => ({
  verifyAdmission: vi.fn(),
}))

const { campaignCandidateProbe, handoffAnchorTiers, recoveryAnchorTiers, requireResolved } =
  await import("../src/features/onboarding/recoveryProbes")

describe("recoveryAnchorTiers", () => {
  it("is the Registry record and nothing else", async () => {
    const tiers = await recoveryAnchorTiers({} as never)
    expect(tiers.map((t) => t.name)).toEqual(["registry"])
    expect(tiers[0]!.probes).toHaveLength(1)
  })
})

describe("handoffAnchorTiers", () => {
  it("adds the campaign's signup record after the Registry wherever a campaign is configured, gate or no gate", async () => {
    const withCampaign = {
      campaignUrl: "https://launch.test.invalid",
      admissionGate: false,
    } as never
    expect((await handoffAnchorTiers(withCampaign)).map((t) => t.name)).toEqual([
      "registry",
      "campaign",
    ])
    const none = { campaignUrl: "", admissionGate: false } as never
    expect((await handoffAnchorTiers(none)).map((t) => t.name)).toEqual(["registry"])
  })
})

describe("campaignCandidateProbe", () => {
  const answering = (check: AdmissionCheck) => {
    const verify = vi.fn(async (_bootstrap: PrivateKeyAccount) => check)
    return { verify, probe: campaignCandidateProbe(verify) }
  }

  it("a key the campaign signed up, granted or still queued, anchors the candidate", async () => {
    for (const check of [
      { status: "granted" },
      { status: "queued", queuePosition: 12 },
    ] as AdmissionCheck[]) {
      const { verify, probe } = answering(check)
      const msk = Fr.random()
      expect(await probe(msk, "0xignored")).toBe("anchored")
      // Asked with the candidate's own bootstrap key, never the sibling's.
      expect(verify.mock.calls[0]![0].address).toMatch(/^0x[0-9a-fA-F]{40}$/)
    }
  })

  it("a key the campaign never saw is absent", async () => {
    const { probe } = answering({ status: "unknown" })
    expect(await probe(Fr.random(), "0xignored")).toBe("absent")
  })

  it("a campaign that cannot answer aborts instead of reading as absent", async () => {
    const { probe } = answering({ status: "unavailable" })
    await expect(probe(Fr.random(), "0xignored")).rejects.toThrow(/could not confirm/)
  })
})

describe("requireResolved", () => {
  const resolved: ResolvedMsk = { kind: "resolved", msk: {} as never, slot: "first", tier: "x" }

  it("passes a resolved candidate through", () => {
    expect(requireResolved(resolved)).toBe(resolved)
  })

  it("maps unknown and ambiguous to the screens' refusals", () => {
    expect(() => requireResolved({ kind: "unknown" })).toThrow(
      expect.objectContaining({ name: "NoWalletForPasskeyError" }),
    )
    expect(() => requireResolved({ kind: "ambiguous", tier: "registry" })).toThrow(
      expect.objectContaining({ name: "AmbiguousPasskeyError" }),
    )
  })
})
