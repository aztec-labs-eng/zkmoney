// @vitest-environment node
import { Fr } from "@aztec-labs/aztec.js/fields"
import { sha256 } from "@aztec-labs/foundation/crypto/sha256"
import type { AccountRecord } from "@obsidion/sdk"
import { afterEach, describe, expect, it, vi } from "vitest"
import { recoverAddress, type Hex } from "viem"
import type { PrivateKeyAccount } from "viem/accounts"
import {
  resolveRecoveredMsk,
  type CandidateProbe,
} from "../../../src/core/services/resolveRecoveredMsk"
import {
  boundGrantCandidateProbe,
  enterTiers,
  recordCandidateProbe,
  reservationCandidateProbe,
  reservedNameHashes,
} from "../../../src/engine/registration/recoveryProbes"
import { WalletError } from "../../../src/engine/errors"
import {
  BOOTSTRAP_SIGNATURE_HEADER,
  DOMAIN_RESERVATION_PREIMAGE,
} from "../../../src/oxide/accountServiceClient"
import { deriveBootstrapKey } from "../../../src/oxide/oxideAccountKeys"

const GENERATIONS = {} as never
const CONFIG = { accountServiceUrl: "https://as.test.invalid" } as never

describe("enterTiers", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("is the outside records with no campaign among them", async () => {
    expect(
      enterTiers({ accountServiceTestMode: false } as never, Date.now, GENERATIONS).map(
        (t) => t.name,
      ),
    ).toEqual(["registry", "reservation"])
    expect(
      enterTiers({ accountServiceTestMode: true } as never, Date.now, GENERATIONS).map(
        (t) => t.name,
      ),
    ).toEqual(["registry", "reservation"])
    expect(
      enterTiers({ accountServiceTestMode: false } as never, Date.now, GENERATIONS, {
        nameHash: `0x${"ab".repeat(32)}`,
        token: "grant-token",
      }).map((t) => t.name),
    ).toEqual(["registry", "name-grant", "reservation"])
  })

  it("asks the account record after the Registry, before the grant and account-service's claim records", async () => {
    const records = async () => undefined
    const grant = { nameHash: `0x${"ab".repeat(32)}` as Hex, token: "grant-token" }
    const config = { accountServiceTestMode: false } as never
    expect(
      enterTiers(config, Date.now, GENERATIONS, grant, undefined, records).map((t) => t.name),
    ).toEqual(["registry", "record", "name-grant", "reservation"])
  })
})

describe("recordCandidateProbe", () => {
  it("anchors only a master key that sealed an account record", async () => {
    const owner = Fr.random()
    const probe = recordCandidateProbe(async (msk) =>
      msk.equals(owner) ? ({ tag: "alice" } as AccountRecord) : undefined,
    )
    expect(await probe(owner, "0x01")).toBe("anchored")
    expect(await probe(Fr.random(), "0x01")).toBe("absent")
  })
})

describe("boundGrantCandidateProbe", () => {
  it("anchors only the bootstrap key that owns the bound grant", async () => {
    const nameHash = `0x${"ab".repeat(32)}` as Hex
    const owner = Fr.random()
    const other = Fr.random()
    const address = deriveBootstrapKey(owner).address
    const lookup = vi.fn(
      async (_hash: Hex, _token: string, bootstrap: PrivateKeyAccount) =>
        bootstrap.address === address,
    )
    const probe = boundGrantCandidateProbe(CONFIG, nameHash, "grant-token", lookup)

    expect(await probe(owner, "0xignored")).toBe("anchored")
    expect(await probe(other, "0xignored")).toBe("absent")
    expect(lookup).toHaveBeenCalledWith(
      nameHash,
      "grant-token",
      expect.objectContaining({ address }),
      CONFIG,
    )
    expect(
      await resolveRecoveredMsk(
        { candidates: { first: other, second: owner }, preferredSlot: "first" } as never,
        async (msk) => msk.toString(),
        [
          { name: "registry", probes: [async () => "absent"] },
          { name: "name-grant", probes: [probe] },
          { name: "reservation", probes: [async () => "absent"] },
        ],
      ),
    ).toMatchObject({ kind: "resolved", slot: "second", tier: "name-grant" })
  })
})

describe("reservationCandidateProbe", () => {
  const H = `0x${"ab".repeat(32)}` as Hex

  it("a lookup that cannot answer aborts instead of reading as absent", async () => {
    const probe = reservationCandidateProbe(CONFIG, Date.now, async () => {
      throw new WalletError("timeout", "/domain/reservation")
    })
    await expect(probe(Fr.random(), "0xignored")).rejects.toMatchObject({ code: "timeout" })
  })

  it("names the one candidate with claims once the Registry and campaign named no one", async () => {
    const first = Fr.random()
    const second = Fr.random()
    const holder = deriveBootstrapKey(second).address
    const lookup = vi.fn(async (bootstrap: PrivateKeyAccount) =>
      bootstrap.address === holder ? [H] : [],
    )
    const absent: CandidateProbe = async () => "absent"
    const tiers = [
      { name: "registry", probes: [absent] },
      { name: "campaign", probes: [absent] },
      { name: "reservation", probes: [reservationCandidateProbe(CONFIG, Date.now, lookup)] },
    ]
    const recovered = { candidates: { first, second }, preferredSlot: "first" } as never
    const result = await resolveRecoveredMsk(recovered, async (m) => m.toString(), tiers)
    expect(result).toMatchObject({ kind: "resolved", slot: "second", tier: "reservation" })

    const both = reservationCandidateProbe(CONFIG, Date.now, async () => [H])
    const ambiguous = await resolveRecoveredMsk(recovered, async (m) => m.toString(), [
      ...tiers.slice(0, 2),
      { name: "reservation", probes: [both] },
    ])
    expect(ambiguous).toEqual({ kind: "ambiguous", tier: "reservation" })
  })
})

describe("reservedNameHashes", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("asks the configured account-service, signed by the key it asks about", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ nameHashes: [`0x${"cd".repeat(32)}`] }), { status: 200 }),
    )
    vi.stubGlobal("fetch", fetchMock)
    const bootstrap = deriveBootstrapKey(Fr.random())

    expect(await reservedNameHashes(bootstrap, CONFIG, Date.now)).toEqual([`0x${"cd".repeat(32)}`])
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe("https://as.test.invalid/domain/reservation")
    const body = JSON.parse(init.body as string) as { keyId: string; timestamp: number }
    expect(body.keyId).toBe(bootstrap.address.toLowerCase())
    const signer = await recoverAddress({
      hash: `0x${Buffer.from(
        sha256(Buffer.from(DOMAIN_RESERVATION_PREIMAGE(body.keyId, body.timestamp), "utf-8")),
      ).toString("hex")}`,
      signature: (init.headers as Record<string, string>)[BOOTSTRAP_SIGNATURE_HEADER] as Hex,
    })
    expect(signer).toBe(bootstrap.address)
  })
})
