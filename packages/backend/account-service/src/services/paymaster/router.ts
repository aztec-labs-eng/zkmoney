/**
 * Paymaster sub-service routes:
 *   GET  /paymaster/info     - open; reports the sponsor mode + EntryPoint
 *   POST /paymaster/sponsor  - gated; op-allowlisted sponsorship
 *
 * Middleware order: freeze (app-level) -> rate-limit (by IP) -> validate ->
 * credential gate -> allowlist -> handler. The gate's preimage is the
 * router-recomputed request fingerprint over the client-controlled op fields (the
 * sponsor rewrites the gas + paymaster fields, so the final op isn't known yet),
 * binding the assertion to the op the client actually asked to sponsor (plan §4.1).
 *
 * The response is exactly the fields the sponsorship fixed — the client adopts
 * them into its own op, signs, and bundles.
 */

import { Router, type Request, type RequestHandler } from "express"
import { z } from "zod"
import { type Address, type Hex, encodeAbiParameters, keccak256, parseAbiParameters } from "viem"
import type { PackedUserOperation } from "@oxide/l1-contracts"

import { validateRequest } from "../../middleware/validation.js"
import { HttpError, respondHttpError } from "../../httpError.js"
import {
  requireCredential,
  type CredentialContext,
  type CredentialGateOptions,
} from "../../gating/credential.js"
import type { AccountServiceLimiters } from "../../gating/rateLimiting.js"
import { UserOpSchema, toPackedUserOp } from "../userOp.js"
import { opAllowlist, type OpAllowlistConfig } from "../opAllowlist.js"
import type { PgSponsorshipQuotaStore } from "../../stores/PgSponsorshipQuotaStore.js"
import type { PaymasterService } from "./paymaster_service.js"

/**
 * The sponsorship quota collaborator, or null when the ledger is disabled. `null` and "no
 * verified subject" are the two ways enforcement is skipped; nothing else bypasses it.
 */
export type QuotaConfig = {
  store: PgSponsorshipQuotaStore
  max: number
  windowSeconds: number
} | null

/**
 * How long we wait on a downstream sponsor before answering the caller. Neither sponsor mode
 * exposes cancellation (Pimlico's fetch carries no signal, self mode's viem path none either),
 * so this bounds the WAIT, not the work: the request may still be in flight upstream when we
 * give up, which is why a timeout charges the slot rather than releasing it.
 */
export const SPONSOR_DEADLINE_MS = 20_000

/** Bookkeeping writes are advisory, but a stalled one must not hold the earned response. */
const SETTLE_WRITE_DEADLINE_MS = 2_000

/** Raised when the wait elapsed — never proof that the work stopped. */
class DeadlineExceeded extends Error {}

async function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  // The abandoned work outlives this race; swallow its late settlement so a rejection that
  // arrives after we stopped listening is not an unhandled rejection.
  work.catch(() => {})
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new DeadlineExceeded()), ms)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

const SponsorSchema = z.object({
  keyId: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9+/_=-]+$/, "keyId must be a base64/base64url App-Attest key id"),
  userOp: UserOpSchema,
})

export const PAYMASTER_SPONSOR_PREIMAGE = (fingerprint: string) =>
  `OBSIDION_ACCT_AUTH_V1:SPONSOR:${fingerprint.toLowerCase()}`

/**
 * A stable fingerprint over the client-controlled unsigned op fields — the
 * App-Attest pre-sign preimage basis. Excludes the sponsor-set paymasterAndData +
 * the account signature.
 */
export function sponsorRequestFingerprint(op: PackedUserOperation): Hex {
  return keccak256(
    encodeAbiParameters(
      parseAbiParameters("address, uint256, bytes, bytes, bytes32, uint256, bytes32"),
      [
        op.sender,
        op.nonce,
        op.initCode,
        op.callData,
        op.accountGasLimits,
        op.preVerificationGas,
        op.gasFees,
      ],
    ),
  )
}

export function createPaymasterRouter(
  service: PaymasterService,
  allowlist: OpAllowlistConfig,
  gateDeps: Omit<CredentialGateOptions, "preimage">,
  quota: QuotaConfig,
  opts: {
    sponsorDeadlineMs?: number
    limiters: Pick<AccountServiceLimiters, "onboardingGated" | "subject">
  },
): Router {
  const sponsorDeadlineMs = opts.sponsorDeadlineMs ?? SPONSOR_DEADLINE_MS
  const { limiters } = opts
  const router = Router()

  router.get("/info", (_req, res) => {
    res.json(service.getInfo())
  })

  const gate: RequestHandler = requireCredential({
    ...gateDeps,
    preimage: (req) =>
      PAYMASTER_SPONSOR_PREIMAGE(sponsorRequestFingerprint(toPackedUserOp(req.body.userOp))),
  })

  router.post(
    "/sponsor",
    limiters.onboardingGated,
    validateRequest(SponsorSchema),
    gate,
    limiters.subject,
    async (req, res) => {
      const userOp = toPackedUserOp(req.body.userOp)
      const slot = quotaSlotFor(req, userOp, quota)
      // Held so the catch can hand the slot back; only a slot this request opened is ours.
      let lease: string | undefined
      try {
        const allow = opAllowlist(userOp, allowlist)
        if (!allow.ok) throw new HttpError(400, `op not allowlisted: ${allow.reason}`)

        if (slot && quota) {
          const decision = await claimOrRefuse(quota, slot)
          if (decision.kind === "new" || decision.kind === "redrive") lease = decision.leaseId
        }

        const s = await withDeadline(service.sponsor(userOp), sponsorDeadlineMs)
        if (slot && quota) await settle(() => quota.store.markSponsored(slot), "markSponsored")

        res.json({
          accountGasLimits: s.accountGasLimits,
          preVerificationGas: s.preVerificationGas.toString(),
          gasFees: s.gasFees,
          paymasterAndData: s.paymasterAndData,
          validUntil: s.validUntil.toString(),
          validAfter: s.validAfter.toString(),
        })
      } catch (err) {
        const timedOut = err instanceof DeadlineExceeded
        if (slot && quota) {
          if (timedOut) {
            // We stopped waiting, but the sponsor may still land — the grant could exist and
            // be spendable. Charge the slot: over-counting costs the caller one slot (a retry
            // of the same op replays it for free), while releasing it would let a second op
            // through on a budget the first may already have spent.
            await settle(() => quota.store.markSponsored(slot), "markSponsored")
          } else if (lease !== undefined) {
            // A definite refusal issues no grant, so the slot it reserved is given back.
            await settle(() => quota.store.releaseSlot({ ...slot, leaseId: lease! }), "releaseSlot")
          }
        }
        respondHttpError(
          res,
          timedOut ? new HttpError(504, "sponsorship timed out", { retryAfterSec: 5 }) : err,
          "paymaster/sponsor",
        )
      }
    },
  )

  return router
}

/** The slot this request would spend, or null when nothing is keyed (disabled / no subject). */
function quotaSlotFor(
  req: Request,
  userOp: PackedUserOperation,
  quota: QuotaConfig,
): { subject: string; account: Address; nonce: bigint } | null {
  if (!quota) return null
  const ctx = req as Request & CredentialContext
  if (!ctx.credentialSubject || !ctx.credentialKind) return null
  return {
    // Namespaced so an App-Attest key id and an X user id can never share a slot.
    subject: `${ctx.credentialKind}:${ctx.credentialSubject}`,
    account: userOp.sender,
    nonce: userOp.nonce,
  }
}

/**
 * Claim the slot, translating the store's refusals into wire errors. A ledger that cannot be
 * read fails closed — sponsoring without a working quota is exactly what the quota exists to
 * prevent.
 */
async function claimOrRefuse(
  quota: NonNullable<QuotaConfig>,
  slot: { subject: string; account: Address; nonce: bigint },
) {
  let decision
  try {
    decision = await quota.store.claimSlot({
      ...slot,
      windowSeconds: quota.windowSeconds,
      max: quota.max,
    })
  } catch (err) {
    console.error("[paymaster/sponsor] quota ledger unavailable:", err)
    throw new HttpError(503, "sponsorship quota ledger unavailable", { retryAfterSec: 5 })
  }
  if (decision.kind === "denied") {
    throw new HttpError(429, "sponsorship quota exceeded for this device/user", {
      details: { reason: "sponsorship_quota_exceeded" },
      retryAfterSec: decision.retryAfterSec,
    })
  }
  if (decision.kind === "inflight") {
    throw new HttpError(503, "a sponsorship attempt for this op is already in flight", {
      details: { reason: "sponsorship_inflight" },
      retryAfterSec: decision.retryAfterSec,
    })
  }
  return decision
}

/**
 * Post-decision bookkeeping is advisory: it must never displace the response already earned.
 * Timeboxed as well as caught — a stalled write never rejects, and awaiting one forever would
 * withhold the response just as surely as throwing.
 */
async function settle(write: () => Promise<void>, label: string): Promise<void> {
  try {
    await withDeadline(write(), SETTLE_WRITE_DEADLINE_MS)
  } catch (err) {
    console.error(`[paymaster/sponsor] ${label} failed:`, err)
  }
}
