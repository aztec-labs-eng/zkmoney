/**
 * Address Registration Endpoint
 *
 * POST /register-address — accepts a stealth deposit address the client derived
 * locally at an ODD nonce, authenticates it against the tag's spending key,
 * re-derives every sweep field from the nonce to confirm the claimed address,
 * and persists a watchable row so the existing SweepPoller funds it.
 *
 * The client owns odd nonces; the gateway's CCIP `generate()` path owns even
 * nonces. This endpoint removes the synchronous gateway round-trip from owner
 * deposit-address display — the device already holds every secret needed to
 * derive the address; it just needs the gateway to watch it.
 *
 * Trust model: the only client input that ends up persisted is the nonce — every
 * sweep field is re-derived gateway-side from the resolved user's stored keys.
 * The client's `depositAddress` is accepted only if the gateway's own
 * re-derivation equals it (case-insensitive). The signature is verified against
 * the RESOLVED user's spending key, never a client-supplied key, so a valid
 * signature over a victim's tag fails (recovered pubkey ≠ resolved key) — the
 * cross-tag-squatting guard.
 *
 * CORS: intentionally no route-level `cors()`. The caller is the native mobile
 * app (CORS is a browser-only mechanism); a route-level policy after the
 * permissive global `cors({ origin: true })` would be a security no-op. If a
 * web client is ever added, restrict the GLOBAL policy for this path instead.
 */

// NOTE: this will most likely be removed when the new spec is introduced, it just reinforces that we are deriving correctly on the client side.

import { Router, type Request, type Response } from "express"

import type { GatewayConfig } from "../utils/config.js"
import type { IUserStore } from "../stores/IUserStore.js"
import type { IStealthAddressStore } from "../stores/IStealthAddressStore.js"
import { StealthAddressService, toStealthAddressRecord } from "../services/StealthAddressService.js"
import { validateRequest } from "../middleware/validation.js"
import {
  registerAddressBodySchema,
  type RegisterAddressBody,
} from "../validation/registerAddressSchema.js"
import {
  computeAddressRegistrationMessageHash,
  isAddressRegistrationTimestampFresh,
} from "../utils/registerAddress.js"
import { verifyRegistrationSignature } from "../utils/register.js"

/**
 * Max outstanding unswept (pending + sweeping) rows per tag. Bounds
 * nonce-exhaustion abuse and unbounded sweep-poller cost from a single tag.
 * Tunable; an honest user funds shown addresses, draining the count.
 */
export const MAX_OUTSTANDING_PENDING_PER_USER = 20

/** Distinct error codes so the client can route the failure (re-enroll, fix
 *  rollup config, retry, etc.) instead of guessing from a generic message. */
type ErrorCode =
  | "EVEN_NONCE"
  | "STALE_TIMESTAMP"
  | "ROLLUP_MISMATCH"
  | "TAG_NOT_FOUND"
  | "MISSING_STEALTH_KEYS"
  | "INVALID_SIGNATURE"
  | "ADDRESS_MISMATCH"
  | "TOO_MANY_PENDING"

function fail(res: Response, status: number, code: ErrorCode, error: string): void {
  res.status(status).json({ error, code })
}

export function createRegisterAddressRouter(
  userStore: IUserStore,
  stealthService: StealthAddressService,
  stealthStore: IStealthAddressStore,
  config: GatewayConfig,
): Router {
  const router = Router()

  router.post(
    "/",
    validateRequest(registerAddressBodySchema, "body"),
    async (req: Request, res: Response) => {
      try {
        const { tag, addressNonce, depositAddress, rollupId, timestamp } =
          req.body as RegisterAddressBody
        const { signature } = req.body as RegisterAddressBody
        const nonce = BigInt(addressNonce)

        // R12: the client owns the ODD partition; even nonces are the gateway's.
        if (nonce % 2n === 0n) {
          return fail(res, 400, "EVEN_NONCE", "addressNonce must be odd (client partition)")
        }

        // R-SEC1: reject a stale (replayed) or far-future signed timestamp.
        const nowSeconds = Math.floor(Date.now() / 1000)
        if (!isAddressRegistrationTimestampFresh(timestamp, nowSeconds)) {
          return fail(res, 400, "STALE_TIMESTAMP", "timestamp outside the allowed window")
        }

        // Bug 8: the client pins rollupId to the gateway's config. A mismatch is a
        // misconfiguration — surface it distinctly, never as a generic "not found".
        if (rollupId !== config.rollupId) {
          return fail(res, 400, "ROLLUP_MISMATCH", "rollupId does not match this gateway's rollup")
        }

        // Resolve the tag on the GATEWAY's rollup (never a client-supplied one).
        const resolution = await userStore.resolveTag(tag, config.rollupId)
        if (!resolution) {
          return fail(res, 404, "TAG_NOT_FOUND", "tag is not registered on this rollup")
        }
        if (
          !resolution.spendingPublicKey ||
          !resolution.viewingKeyNodeXpriv ||
          !resolution.refundBasePublicKey
        ) {
          return fail(
            res,
            400,
            "MISSING_STEALTH_KEYS",
            "tag has no stealth keys on file — re-enroll stealth keys",
          )
        }

        // Verify the signature against the RESOLVED user's spending key (gated in
        // test mode, which the startup guard prevents on networked tiers).
        if (!config.IS_TEST_MODE) {
          const messageHash = computeAddressRegistrationMessageHash({
            tag,
            addressNonce: nonce,
            depositAddress,
            rollupId,
            timestamp,
          })
          const sig = verifyRegistrationSignature(
            signature,
            messageHash,
            resolution.spendingPublicKey,
          )
          if (!sig.valid) {
            return fail(res, 401, "INVALID_SIGNATURE", `invalid signature: ${sig.error}`)
          }
        }

        // re-derive every sweep field from the nonce and require it to match
        // the client's claimed address (case-insensitive). This is the integrity
        // gate — the client never injects sweep fields, only proposes a nonce.
        const derived = await stealthService.deriveAt(
          resolution.spendingPublicKey as `0x${string}`,
          resolution.l2Address,
          resolution.viewingKeyNodeXpriv,
          resolution.refundBasePublicKey as `0x${string}`,
          nonce,
        )
        if (derived.depositAddress.toLowerCase() !== depositAddress.toLowerCase()) {
          return fail(
            res,
            400,
            "ADDRESS_MISMATCH",
            "gateway re-derivation does not match the submitted depositAddress",
          )
        }

        // Per-user cap, but never block an idempotent re-registration of
        // an address already watched (app relaunch / multi-device).
        const alreadyWatched = await stealthStore.getAddress(derived.depositAddress)
        if (!alreadyWatched) {
          const outstanding = await stealthStore.countUnswept(tag)
          if (outstanding >= MAX_OUTSTANDING_PENDING_PER_USER) {
            return fail(
              res,
              429,
              "TOO_MANY_PENDING",
              "too many outstanding unswept registrations for this tag",
            )
          }
        }

        // Persist the GATEWAY-derived row idempotently. Both fresh insert and
        // ON CONFLICT return 2xx so concurrent multi-device registrations of the
        // same derived address both safely reveal.
        const persisted = await stealthStore.addAddress(
          toStealthAddressRecord(derived, {
            nonce,
            l2Address: resolution.l2Address,
            username: tag,
            createdAt: Date.now(),
          }),
        )

        res.status(200).json({
          depositAddress: derived.depositAddress,
          status: persisted.status,
        })
      } catch (err) {
        console.error("[POST /register-address] error:", err)
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
      }
    },
  )

  return router
}
