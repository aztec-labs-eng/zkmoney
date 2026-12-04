/**
 * POST /domain/link-ticket as the wire sees it: a real bootstrap-key gate, a real link key
 * signature, a stubbed L1, and the real ticket and policy stores.
 */
import { createHash } from "node:crypto"
import express, { type Express } from "express"
import { afterAll, beforeEach, describe, expect, it } from "vitest"
import { privateKeyToAccount } from "viem/accounts"
import type { Hex } from "viem"
import { predictLinkSipaAddressLocally } from "@obsidion/l1-contracts/link_sipa.js"

import { createPool } from "../../src/db/pool.js"
import { PgGoldenTicketStore } from "../../src/stores/PgGoldenTicketStore.js"
import { PgNamePolicyStore } from "../../src/stores/PgNamePolicyStore.js"
import type { DomainService } from "../../src/services/domain/domain_service.js"
import { LINK_TICKET_PREIMAGE, createDomainRouter } from "../../src/services/domain/router.js"
import {
  BOOTSTRAP_SIGNATURE_HEADER,
  BootstrapKeyCredential,
} from "../../src/gating/bootstrapKeyCredential.js"
import {
  LINK_TICKET_KEY_MESSAGE,
  type LinkTicketChain,
  type LinkTicketConfig,
} from "../../src/linkTicket/linkTicket.js"
import { disabledLimiters } from "../harness/limiters.js"
import { withServer } from "../harness/withServer.js"

const bootstrap = privateKeyToAccount(`0x${"42".repeat(32)}` as Hex)
const stranger = privateKeyToAccount(`0x${"43".repeat(32)}` as Hex)
const linkKey = privateKeyToAccount(`0x${"44".repeat(32)}` as Hex)
const funder = privateKeyToAccount(`0x${"45".repeat(32)}` as Hex).address
const NOW = 1_800_000_000
const EXPIRY = BigInt(NOW + 86_400)
const pool = createPool()
const policy = new PgNamePolicyStore(pool)

const config: LinkTicketConfig = {
  factory: `0x${"aa".repeat(20)}`,
  token: `0x${"bb".repeat(20)}`,
  threshold: 3n * 10n ** 18n,
  funders: [funder],
  expiryMarginSeconds: 3600,
  paused: false,
}
const funded: LinkTicketChain = {
  linkState: async () => ({ balance: 10n * 10n ** 18n, claimed: false }),
  now: async () => NOW,
}

/** Only what /info and the route read from the service. */
const service = {
  registry: `0x${"11".repeat(20)}`,
  chainId: 31337n,
  domainOwner: `0x${"22".repeat(20)}`,
  domainOwnerPubKey: `0x${"33".repeat(64)}`,
  ticketSchedule: { fee: 500_000_000_000_000_000n, minDeposit: 0n },
} as unknown as DomainService

function buildApp(chain = funded, ticketConfig = config): Express {
  const app = express()
  app.use(express.json({ limit: "200kb" }))
  app.use(
    "/domain",
    createDomainRouter(
      service,
      { testMode: false, verifiers: [new BootstrapKeyCredential()] },
      disabledLimiters(),
      undefined,
      { config: ticketConfig, store: new PgGoldenTicketStore(pool), chain },
    ),
  )
  return app
}

async function redeem(
  base: string,
  signer: typeof bootstrap,
  link: { key?: typeof linkKey; funder?: string; expiry?: bigint; signFor?: string } = {},
): Promise<{ status: number; json: Record<string, unknown> }> {
  const key = link.key ?? linkKey
  const args = {
    linkKey: key.address,
    funder: (link.funder ?? funder) as Hex,
    expiry: link.expiry ?? EXPIRY,
  }
  const subject = signer.address.toLowerCase()
  const sipa = predictLinkSipaAddressLocally(config.factory, args)
  const body = {
    keyId: subject,
    owner: subject,
    linkKey: args.linkKey,
    funder: args.funder,
    expiry: args.expiry.toString(),
    signature: await key.signMessage({
      message: LINK_TICKET_KEY_MESSAGE(sipa, link.signFor ?? subject),
    }),
  }
  const preimage = LINK_TICKET_PREIMAGE(body.linkKey, body.funder, body.expiry, body.owner)
  const hash = createHash("sha256").update(preimage, "utf-8").digest()
  const res = await fetch(`${base}/domain/link-ticket`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [BOOTSTRAP_SIGNATURE_HEADER]: await signer.sign({ hash: `0x${hash.toString("hex")}` }),
    },
    body: JSON.stringify(body),
  })
  return { status: res.status, json: (await res.json()) as Record<string, unknown> }
}

describe("POST /domain/link-ticket", () => {
  beforeEach(async () => {
    await pool.query("TRUNCATE terms_grants, golden_tickets, entitlements")
  })
  afterAll(async () => {
    await pool.end()
  })

  it("advertises the factory, the threshold, the funders and the ticket schedule on /info", async () => {
    await withServer(buildApp(), async (base) => {
      const info = (await (await fetch(`${base}/domain/info`)).json()) as Record<string, unknown>
      expect(info.linkTicket).toEqual({
        factory: config.factory,
        token: config.token,
        threshold: "3000000000000000000",
        funders: [funder],
        schedule: { fee: "500000000000000000", minDeposit: "0" },
      })
    })
  })

  it("grants the paylink entitlement to the holder of a funded link's key, once per link", async () => {
    await withServer(buildApp(), async (base) => {
      expect(await redeem(base, bootstrap)).toEqual({ status: 200, json: { status: "created" } })
      expect(await policy.entitlementFor(bootstrap.address)).toBe("paylink")
      expect(await redeem(base, bootstrap)).toEqual({ status: 200, json: { status: "repeat" } })

      const second = await redeem(base, stranger)
      expect(second.status).toBe(409)
      expect(await policy.entitlementFor(stranger.address)).toBeUndefined()
    })
  })

  it("paused: advertises no offer, refuses the redeem, and leaves the ticket for later", async () => {
    await withServer(buildApp(funded, { ...config, paused: true }), async (base) => {
      const info = (await (await fetch(`${base}/domain/info`)).json()) as Record<string, unknown>
      expect(info.linkTicket).toBeNull()
      expect(await redeem(base, bootstrap)).toEqual({
        status: 503,
        json: { error: "ticket_paused" },
      })
    })
    await withServer(buildApp(), async (base) => {
      expect(await redeem(base, bootstrap)).toEqual({ status: 200, json: { status: "created" } })
    })
  })

  it.each([
    {
      refusal: "a link someone else funded",
      link: { funder: stranger.address },
      chain: funded,
      status: 403,
      error: "link_funder_not_accepted",
    },
    {
      refusal: "a link key signature made for another subject",
      link: { signFor: stranger.address },
      chain: funded,
      status: 400,
      error: "link_ticket_invalid",
    },
    {
      refusal: "a link that was claimed",
      link: {},
      chain: { ...funded, linkState: async () => ({ balance: 10n ** 19n, claimed: true }) },
      status: 409,
      error: "link_claimed",
    },
    {
      refusal: "a link below the threshold",
      link: {},
      chain: {
        ...funded,
        linkState: async () => ({ balance: config.threshold - 1n, claimed: false }),
      },
      status: 400,
      error: "link_below_threshold",
    },
    {
      refusal: "a link inside the expiry margin",
      link: { expiry: BigInt(NOW + 3600) },
      chain: funded,
      status: 400,
      error: "link_expired",
    },
  ])("refuses $refusal and grants nothing", async ({ link, chain, status, error }) => {
    await withServer(buildApp(chain), async (base) => {
      expect(await redeem(base, bootstrap, link)).toEqual({ status, json: { error } })
      expect(await policy.entitlementFor(bootstrap.address)).toBeUndefined()
    })
  })
})
