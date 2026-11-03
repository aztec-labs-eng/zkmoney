/**
 * POST /domain/golden-ticket as the wire sees it: a real bootstrap-key gate, the real bb.js verifier
 * over a proof the sdk sandbox test produced, a stubbed node, and the real ticket and policy stores.
 */
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import express, { type Express } from "express"
import { afterAll, beforeEach, describe, expect, it } from "vitest"
import { privateKeyToAccount } from "viem/accounts"
import type { Address, Hex } from "viem"

import { createPool } from "../../src/db/pool.js"
import { PgGoldenTicketStore } from "../../src/stores/PgGoldenTicketStore.js"
import { PgNamePolicyStore } from "../../src/stores/PgNamePolicyStore.js"
import type { DomainService } from "../../src/services/domain/domain_service.js"
import { GOLDEN_TICKET_PREIMAGE, createDomainRouter } from "../../src/services/domain/router.js"
import {
  BOOTSTRAP_SIGNATURE_HEADER,
  BootstrapKeyCredential,
} from "../../src/gating/bootstrapKeyCredential.js"
import type { GoldenTicketConfig } from "../../src/goldenTicket/verifier.js"
import { disabledLimiters } from "../harness/limiters.js"
import { withServer } from "../harness/withServer.js"

interface Fixture {
  proof: string
  publicInputs: string[]
  root: Hex
  blockNumber: number
  threshold: string
  token: Hex
  classIds: [Hex, Hex]
  owner: Address
  nullifier: Hex
}
const fixture = JSON.parse(
  readFileSync(resolve(__dirname, "../fixtures/golden-ticket.json"), "utf-8"),
) as Fixture

// The fixture's `owner` is this key's address; the sdk test binds the proof to it.
const bootstrap = privateKeyToAccount(`0x${"42".repeat(32)}` as Hex)
const stranger = privateKeyToAccount(`0x${"43".repeat(32)}` as Hex)
const pool = createPool()
const policy = new PgNamePolicyStore(pool)

const config: GoldenTicketConfig = {
  threshold: BigInt(fixture.threshold),
  token: fixture.token,
  classIds: fixture.classIds,
  nodeUrl: "stub",
  rootWindowBlocks: 10,
  paused: false,
}

/** Only what /info reads; the ticket route itself never touches the service. */
const service = {
  registry: `0x${"11".repeat(20)}`,
  chainId: 31337n,
  domainOwner: `0x${"22".repeat(20)}`,
  domainOwnerPubKey: `0x${"33".repeat(64)}`,
  ticketSchedule: { fee: 500_000_000_000_000_000n, minDeposit: 0n },
} as unknown as DomainService

function buildApp(latest = fixture.blockNumber, ticketConfig = config): Express {
  const app = express()
  app.use(express.json({ limit: "200kb" }))
  app.use(
    "/domain",
    createDomainRouter(
      service,
      { testMode: false, verifiers: [new BootstrapKeyCredential()] },
      disabledLimiters(),
      {
        config: ticketConfig,
        store: new PgGoldenTicketStore(pool),
        chain: {
          latestBlock: async () => latest,
          noteHashTreeRoot: async (n) => (n === fixture.blockNumber ? fixture.root : undefined),
        },
        reviewedClassIds: async () => [],
      },
    ),
  )
  return app
}

async function redeem(
  base: string,
  signer: typeof bootstrap,
  body: Record<string, unknown> = {},
): Promise<{ status: number; json: Record<string, unknown> }> {
  const full = {
    keyId: signer.address.toLowerCase(),
    proof: `0x${fixture.proof}`,
    root: fixture.root,
    blockNumber: fixture.blockNumber,
    owner: fixture.owner,
    nullifier: fixture.nullifier,
    ...body,
  }
  const preimage = GOLDEN_TICKET_PREIMAGE(String(full.nullifier), String(full.owner))
  const hash = createHash("sha256").update(preimage, "utf-8").digest()
  const signature = await signer.sign({ hash: `0x${hash.toString("hex")}` })
  const res = await fetch(`${base}/domain/golden-ticket`, {
    method: "POST",
    headers: { "content-type": "application/json", [BOOTSTRAP_SIGNATURE_HEADER]: signature },
    body: JSON.stringify(full),
  })
  return { status: res.status, json: (await res.json()) as Record<string, unknown> }
}

describe("POST /domain/golden-ticket", () => {
  beforeEach(async () => {
    await pool.query("TRUNCATE terms_grants, golden_tickets, entitlements")
  })
  afterAll(async () => {
    await pool.end()
  })

  it("advertises the threshold and the schedule a ticket buys on /info", async () => {
    await withServer(buildApp(), async (base) => {
      const info = (await (await fetch(`${base}/domain/info`)).json()) as Record<string, unknown>
      expect(info.goldenTicket).toEqual({
        threshold: fixture.threshold,
        schedule: { fee: "500000000000000000", minDeposit: "0" },
      })
    })
  })

  it("paused: advertises no offer, refuses the redeem, and leaves the ticket for later", async () => {
    await withServer(buildApp(fixture.blockNumber, { ...config, paused: true }), async (base) => {
      const info = (await (await fetch(`${base}/domain/info`)).json()) as Record<string, unknown>
      expect(info.goldenTicket).toBeNull()
      const refused = await redeem(base, bootstrap)
      expect(refused).toEqual({ status: 503, json: { error: "ticket_paused" } })
      expect(await policy.entitlementFor(bootstrap.address)).not.toBe("paylink")
    })
    await withServer(buildApp(), async (base) => {
      expect(await redeem(base, bootstrap)).toEqual({ status: 200, json: { status: "created" } })
    })
  }, 60_000)

  it("verifies the proof, burns the nullifier, and grants the paylink entitlement", async () => {
    await withServer(buildApp(), async (base) => {
      const first = await redeem(base, bootstrap)
      expect(first).toEqual({ status: 200, json: { status: "created" } })
      expect(await policy.entitlementFor(bootstrap.address)).toBe("paylink")

      const again = await redeem(base, bootstrap)
      expect(again).toEqual({ status: 200, json: { status: "repeat" } })
    })
  }, 60_000)

  it("refuses a ticket bound to someone else, and a spent ticket from a second key", async () => {
    await withServer(buildApp(), async (base) => {
      // The signer is not the proof's owner.
      const mismatch = await redeem(base, stranger)
      expect(mismatch.status).toBe(403)
      expect(mismatch.json.error).toBe("ticket_owner_mismatch")

      await redeem(base, bootstrap)
      // Same nullifier, a proof re-bound by lying about the owner: the proof no longer verifies.
      const forged = await redeem(base, stranger, { owner: stranger.address })
      expect(forged.status).toBe(400)
      expect(forged.json.error).toBe("ticket_invalid")
    })
  }, 60_000)

  it("refuses a stale or mismatched root and a tampered proof", async () => {
    await withServer(buildApp(fixture.blockNumber + 11), async (base) => {
      const stale = await redeem(base, bootstrap)
      expect(stale.json.error).toBe("ticket_root_stale")
    })
    await withServer(buildApp(), async (base) => {
      const wrongRoot = await redeem(base, bootstrap, { root: `0x${"11".repeat(32)}` })
      expect(wrongRoot.json.error).toBe("ticket_root_mismatch")

      const flipped = `0x${(parseInt(fixture.proof.slice(0, 2), 16) ^ 1)
        .toString(16)
        .padStart(2, "0")}${fixture.proof.slice(2)}`
      const tampered = await redeem(base, bootstrap, { proof: flipped })
      expect(tampered.json.error).toBe("ticket_invalid")
      expect(await policy.entitlementFor(bootstrap.address)).toBeUndefined()
    })
  }, 60_000)
})
