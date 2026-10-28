/**
 * The class pair POST /domain/golden-ticket checks a proof against: a real bootstrap-key gate, the
 * real verifier over proofs the sdk's real-circuit test made (`goldenTicketOlderClass.test.ts`), the
 * config-client artifact catalog over a stubbed manifest fetch, and a stubbed node and ticket store.
 */
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import express, { type Express } from "express"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { privateKeyToAccount } from "viem/accounts"
import type { Address, Hex } from "viem"
import { createArtifactCatalog } from "@obsidion/config-client"

import type { DomainService } from "../../src/services/domain/domain_service.js"
import { GOLDEN_TICKET_PREIMAGE, createDomainRouter } from "../../src/services/domain/router.js"
import {
  BOOTSTRAP_SIGNATURE_HEADER,
  BootstrapKeyCredential,
} from "../../src/gating/bootstrapKeyCredential.js"
import type { GoldenTicketConfig } from "../../src/goldenTicket/verifier.js"
import type { PgGoldenTicketStore } from "../../src/stores/PgGoldenTicketStore.js"
import { disabledLimiters } from "../harness/limiters.js"
import { withServer } from "../harness/withServer.js"

interface Ticket {
  proof: Hex
  nullifier: Hex
  classIds: [Hex, Hex]
}
interface Fixture {
  root: Hex
  blockNumber: number
  threshold: string
  token: Hex
  classIds: [Hex, Hex]
  olderDirectClassId: Hex
  owner: Address
  current: Ticket
  olderDirect: Ticket
}
const fixture = JSON.parse(
  readFileSync(resolve(__dirname, "../fixtures/golden-ticket-pairs.json"), "utf-8"),
) as Fixture
const [DIRECT, EMAIL] = fixture.classIds
const OLDER_DIRECT = fixture.olderDirectClassId
const OLDER_EMAIL = `0x${"1e".repeat(32)}` as Hex
const UNREVIEWED = `0x${"0b".repeat(32)}` as Hex

// The fixture's owner is this key's address.
const bootstrap = privateKeyToAccount(`0x${"42".repeat(32)}` as Hex)

const PROFILE = { profileId: "staging-v5", versionId: "0.0.2" }
const manifestBytes = JSON.stringify({
  schemaVersion: "1",
  ...PROFILE,
  classes: {
    [OLDER_DIRECT]: { name: "PaylinkDirect", artifact: { sha256: "a".repeat(64) } },
    [OLDER_EMAIL]: { name: "PaylinkEmail", artifact: { sha256: "b".repeat(64) } },
  },
})
const manifestSha256 = createHash("sha256").update(manifestBytes).digest("hex")

const config: GoldenTicketConfig = {
  threshold: BigInt(fixture.threshold),
  token: fixture.token,
  classIds: fixture.classIds,
  nodeUrl: "stub",
  rootWindowBlocks: 10,
  paused: false,
}

const service = {
  registry: `0x${"11".repeat(20)}`,
  chainId: 31337n,
  domainOwner: `0x${"22".repeat(20)}`,
  domainOwnerPubKey: `0x${"33".repeat(64)}`,
  ticketSchedule: { fee: 500_000_000_000_000_000n, minDeposit: 0n },
} as unknown as DomainService

const manifestFetch = vi.fn<typeof fetch>()
const redeemed = vi.fn(async () => "created" as const)

/** A service over one catalog, so the manifest is fetched once and shared across requests. */
function buildApp(): Express {
  const catalog = createArtifactCatalog({
    profileUrl: "https://config.example/profiles/v5/current.json",
    ...PROFILE,
    expectedSha256: manifestSha256,
    fetchImpl: manifestFetch,
  })
  const app = express()
  app.use(express.json({ limit: "200kb" }))
  app.use(
    "/domain",
    createDomainRouter(
      service,
      { testMode: false, verifiers: [new BootstrapKeyCredential()] },
      disabledLimiters(),
      {
        config,
        store: { redeem: redeemed } as unknown as PgGoldenTicketStore,
        chain: {
          latestBlock: async () => fixture.blockNumber,
          noteHashTreeRoot: async (n) => (n === fixture.blockNumber ? fixture.root : undefined),
        },
        reviewedClassIds: catalog.classIds,
      },
    ),
  )
  return app
}

async function redeem(
  base: string,
  ticket: Ticket,
  classIds?: readonly [Hex, Hex],
): Promise<{ status: number; json: Record<string, unknown> }> {
  const body = {
    keyId: bootstrap.address.toLowerCase(),
    proof: ticket.proof,
    root: fixture.root,
    blockNumber: fixture.blockNumber,
    owner: fixture.owner,
    nullifier: ticket.nullifier,
    ...(classIds && { classIds }),
  }
  const preimage = GOLDEN_TICKET_PREIMAGE(body.nullifier, body.owner)
  const hash = createHash("sha256").update(preimage, "utf-8").digest()
  const signature = await bootstrap.sign({ hash: `0x${hash.toString("hex")}` })
  const res = await fetch(`${base}/domain/golden-ticket`, {
    method: "POST",
    headers: { "content-type": "application/json", [BOOTSTRAP_SIGNATURE_HEADER]: signature },
    body: JSON.stringify(body),
  })
  return { status: res.status, json: (await res.json()) as Record<string, unknown> }
}

const created = { status: 200, json: { status: "created" } }
const refused = (status: number, error: string) => ({ status, json: { error } })

describe("POST /domain/golden-ticket class pair", () => {
  beforeEach(() => {
    redeemed.mockClear()
    manifestFetch.mockReset()
    manifestFetch.mockImplementation(async () => new Response(manifestBytes, { status: 200 }))
  })

  it("accepts the current pair, named or not, without reading the manifest", async () => {
    await withServer(buildApp(), async (base) => {
      expect(await redeem(base, fixture.current, [DIRECT, EMAIL])).toEqual(created)
      expect(await redeem(base, fixture.current)).toEqual(created)
    })
    expect(manifestFetch).not.toHaveBeenCalled()
  }, 60_000)

  it("accepts an older reviewed direct class beside the current email class", async () => {
    await withServer(buildApp(), async (base) => {
      expect(await redeem(base, fixture.olderDirect, [OLDER_DIRECT, EMAIL])).toEqual(created)
    })
    expect(manifestFetch).toHaveBeenCalledOnce()
    expect(String(manifestFetch.mock.calls[0]![0])).toBe(
      "https://config.example/artifacts/v5/0.0.2.json",
    )
  }, 60_000)

  it("refuses an unreviewed class, and a reviewed class in the other flavor's slot", async () => {
    await withServer(buildApp(), async (base) => {
      expect(await redeem(base, fixture.olderDirect, [UNREVIEWED, EMAIL])).toEqual(
        refused(400, "ticket_class_unreviewed"),
      )
      expect(await redeem(base, fixture.olderDirect, [DIRECT, OLDER_DIRECT])).toEqual(
        refused(400, "ticket_class_unreviewed"),
      )
      expect(await redeem(base, fixture.olderDirect, [OLDER_EMAIL, EMAIL])).toEqual(
        refused(400, "ticket_class_unreviewed"),
      )
    })
    expect(redeemed).not.toHaveBeenCalled()
  }, 60_000)

  it("refuses a reviewed pair the proof was not made for", async () => {
    await withServer(buildApp(), async (base) => {
      expect(await redeem(base, fixture.olderDirect)).toEqual(refused(400, "ticket_invalid"))
      expect(await redeem(base, fixture.olderDirect, [DIRECT, OLDER_EMAIL])).toEqual(
        refused(400, "ticket_invalid"),
      )
      expect(await redeem(base, fixture.current, [OLDER_DIRECT, EMAIL])).toEqual(
        refused(400, "ticket_invalid"),
      )
    })
    expect(redeemed).not.toHaveBeenCalled()
  }, 60_000)

  it("refuses only older classes while the manifest is unreachable, and retries it next request", async () => {
    manifestFetch.mockRejectedValueOnce(new Error("connect ECONNREFUSED"))
    await withServer(buildApp(), async (base) => {
      expect(await redeem(base, fixture.olderDirect, [OLDER_DIRECT, EMAIL])).toEqual(
        refused(503, "ticket_classes_unavailable"),
      )
      expect(await redeem(base, fixture.current, [DIRECT, EMAIL])).toEqual(created)
      expect(await redeem(base, fixture.olderDirect, [OLDER_DIRECT, EMAIL])).toEqual(created)
    })
    expect(manifestFetch).toHaveBeenCalledTimes(2)
  }, 60_000)
})
