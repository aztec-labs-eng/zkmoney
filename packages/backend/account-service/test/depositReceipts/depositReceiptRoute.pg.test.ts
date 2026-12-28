/** POST /domain/deposit-receipt over the real ledger and a real domain-owner key; L1 is each test's. */
import express, { type Express } from "express"
import { afterAll, beforeEach, describe, expect, it } from "vitest"
import {
  encodeFunctionData,
  erc20Abi,
  numberToHex,
  slice,
  verifyTypedData,
  zeroAddress,
  zeroHash,
  type Address,
  type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import {
  encodeRegistrationIntentData,
  encodeRegistrationProofs,
} from "@obsidion/l1-contracts/intent.js"
import { buildDepositReceiptTypedData } from "@obsidion/l1-contracts/name_registry.js"
import { encodeDeploySIPA, encodeDeployAndSweep } from "@obsidion/l1-contracts/sipa_factory.js"

import { createApp } from "../../app.js"
import { createPool } from "../../src/db/pool.js"
import { DepositReceiptIssuer } from "../../src/depositReceipts/issuer.js"
import { PgDepositReceiptStore } from "../../src/depositReceipts/PgDepositReceiptStore.js"
import { createDepositReceiptRouter } from "../../src/depositReceipts/router.js"
import { OperatorSigner } from "../../src/signers/OperatorSigner.js"
import { domainOnlyConfig } from "../harness/config.js"
import { withServer } from "../harness/withServer.js"

const CHAIN_ID = 31337n
const REGISTRY = `0x${"11".repeat(20)}` as Address
const OWNER_KEY = `0x${"44".repeat(32)}` as Hex
const NOW = 2_000_000_000
const pool = createPool()
const name = (n: number): Hex => `0x${n.toString(16).padStart(64, "0")}`

/** The calldata of the sweep that registers name `n` with the NameClaim of `nonce`. */
function sweepOf(n: number, nonce: bigint = BigInt(n)): Hex {
  const signature = `0x${"ef".repeat(65)}` as Hex
  return encodeDeployAndSweep({
    recoveryCommitment: zeroHash,
    resweepable: false,
    token: zeroAddress,
    relayer: zeroAddress,
    intentData: encodeRegistrationIntentData({
      owner: zeroAddress,
      nameHash: name(n),
      record: {
        l2Address: zeroHash,
        rollupVersion: 1n,
        publicKey: { x: 1n, y: 2n },
        resolverOperator: zeroAddress,
      },
      fee: 1n,
      recipientCommitment: zeroHash,
      namePortalRecipient: zeroHash,
    }),
    proofs: encodeRegistrationProofs({
      consentSig: signature,
      bootstrap: zeroAddress,
      domainAuth: { nonce, deadline: 1n, signature },
      signedTerms: { fee: 1n, minDeposit: 1n, nonce: 1n, deadline: 1n, signature },
      r1Install: { keys: [], signature },
    }),
  })
}

interface L1 {
  now: number
  /** Whether sweeps run, or the failure of the read that asks. */
  sweepsRun: boolean | Error
  registered: Set<Hex>
}

/** Runs `fn` against the route on a fake L1 that the test may change while it runs. */
async function withRoute(
  opts: { limit?: number; l1?: Partial<L1> },
  fn: (request: (sweep: unknown) => Promise<Response>, l1: L1) => Promise<void>,
): Promise<void> {
  const l1: L1 = { now: NOW, sweepsRun: true, registered: new Set(), ...opts.l1 }
  const issuer = new DepositReceiptIssuer({
    chainId: CHAIN_ID,
    registry: REGISTRY,
    signer: await OperatorSigner.fromKeyMaterial({ label: "domainOwner", privateKey: OWNER_KEY }),
    store: new PgDepositReceiptStore(pool, { limit: opts.limit ?? 5, holdSeconds: 172_800 }),
    chainNow: async () => l1.now,
    sweepRuns: async () => {
      if (l1.sweepsRun instanceof Error) throw l1.sweepsRun
      return l1.sweepsRun
    },
    nameRegistered: async (nameHash) => l1.registered.has(nameHash),
  })
  const app = express()
    .use(express.json())
    .use(
      "/domain",
      createDepositReceiptRouter((_req, _res, next) => next(), issuer),
    )
  await withServer(app, (base) => fn((sweep) => requestReceipt(base, sweep), l1))
}

const requestReceipt = (base: string, sweep: unknown): Promise<Response> =>
  fetch(`${base}/domain/deposit-receipt`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sweep }),
  })

const openReceipts = async (): Promise<number> => {
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM deposit_receipts")
  return (rows[0] as { n: number }).n
}

beforeEach(async () => {
  await pool.query("TRUNCATE deposit_receipts")
})

afterAll(async () => {
  await pool.end()
})

describe("POST /domain/deposit-receipt", () => {
  it("answers the domain owner's receipt for the sweep's claim, good for an hour", async () => {
    await withRoute({}, async (request) => {
      const res = await request(sweepOf(1, 7n))
      expect(res.status).toBe(200)
      const receipt = await res.json()
      expect(receipt.validUntil).toBe(String(NOW + 3_600))
      const signedByOwner = await verifyTypedData({
        address: privateKeyToAccount(OWNER_KEY).address,
        ...buildDepositReceiptTypedData({
          chainId: CHAIN_ID,
          nameRegistry: REGISTRY,
          claimNonce: 7n,
          validUntil: BigInt(receipt.validUntil),
        }),
        signature: receipt.signature,
      })
      expect(signedByOwner).toBe(true)
    })
  })

  it.each([
    ["none", undefined],
    ["not hex", "sweep"],
    ["another contract's call", encodeFunctionData({ abi: erc20Abi, functionName: "decimals" })],
    [
      "a deployment without a sweep",
      encodeDeploySIPA({ intentHash: zeroHash, recoveryCommitment: zeroHash, resweepable: false }),
    ],
    ["a cut-off sweep", slice(sweepOf(1), 0, 400)],
  ])("rejects a request whose sweep is %s with 400", async (_, sweep) => {
    await withRoute({}, async (request) => {
      expect((await request(sweep)).status).toBe(400)
      expect(await openReceipts()).toBe(0)
    })
  })

  it("refuses a sweep that reverts on L1, and signs it once it runs", async () => {
    await withRoute({ l1: { sweepsRun: false } }, async (request, l1) => {
      const res = await request(sweepOf(1))
      expect(res.status).toBe(409)
      expect(await res.json()).toMatchObject({ reason: "sweep_reverts" })
      expect(await openReceipts()).toBe(0)

      l1.sweepsRun = true
      expect((await request(sweepOf(1))).status).toBe(200)
    })
  })

  it("answers a retryable 503, and opens no receipt, while L1 does not answer", async () => {
    await withRoute({ l1: { sweepsRun: new Error("L1 is down") } }, async (request) => {
      const res = await request(sweepOf(1))
      expect(res.status).toBe(503)
      expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0)
      expect(await openReceipts()).toBe(0)
    })
  })

  it("answers 503 at the cap, and serves the next sign-up once one of the open ones registered", async () => {
    await withRoute({ limit: 2 }, async (request, l1) => {
      expect((await request(sweepOf(1))).status).toBe(200)
      expect((await request(sweepOf(2))).status).toBe(200)
      const full = await request(sweepOf(3))
      expect(full.status).toBe(503)
      expect(await full.json()).toMatchObject({ reason: "receipts_full" })
      expect(Number(full.headers.get("retry-after"))).toBeGreaterThan(0)

      l1.registered.add(name(1))
      expect((await request(sweepOf(3))).status).toBe(200)
      expect((await request(sweepOf(4))).status).toBe(503)
    })
  })

  it("tells another claim of the name how long the first one's receipt lasts", async () => {
    await withRoute({}, async (request, l1) => {
      await request(sweepOf(1, 7n))
      l1.now += 600
      const res = await request(sweepOf(1, 8n))
      expect(res.status).toBe(409)
      expect(await res.json()).toMatchObject({ reason: "receipt_held" })
      expect(res.headers.get("retry-after")).toBe("3000")
    })
  })
})

describe("the composed service", () => {
  const FACTORY = `0x${"71".repeat(20)}` as Address

  /** An L1 node where `sweep` sent to `factory` is the only call that does not revert. */
  const l1Node = (factory: Address, sweep: Hex): Express =>
    express()
      .use(express.json())
      .use((req, res) => {
        const { id, method, params } = req.body
        const call = method === "eth_call" ? params[0] : undefined
        const answer =
          method === "eth_getBlockByNumber"
            ? { result: { number: "0x1", timestamp: numberToHex(NOW), transactions: [] } }
            : call?.to === factory && call.data === sweep
            ? { result: "0x" }
            : { error: { code: 3, message: "execution reverted" } }
        res.json({ jsonrpc: "2.0", id, ...answer })
      })

  it("test-runs the sweep on the deployment's registration factory", async () => {
    await withServer(l1Node(FACTORY, sweepOf(1)), async (l1RpcUrl) => {
      const { app, shutdown } = await createApp(
        domainOnlyConfig({ registrationSIPAFactory: FACTORY, l1RpcUrl }),
      )
      try {
        await withServer(app, async (base) => {
          expect((await requestReceipt(base, sweepOf(1))).status).toBe(200)
          expect((await requestReceipt(base, sweepOf(2))).status).toBe(409)
        })
      } finally {
        await shutdown()
      }
    })
  })
})
