/**
 * POST /register — Register or refresh an `aztecTagHash -> xmtpAddress` mapping.
 *
 * Authenticated with Apple App Attest. The server derives the App Attest
 * challenge deterministically from the request, so the client cannot
 * spoof a different binding than what was attested.
 *
 * Challenge preimage:
 *   OBSIDION_XMTP_REGISTRY_V1:REGISTER:{tagHash}:{xmtpAddress}:{xmtpInboxId ?? ""}
 */

import { createHash } from "node:crypto"
import { Router } from "express"
import type { Request, Response } from "express"
import rateLimit from "express-rate-limit"
import { validateRequest } from "../middleware/validation.js"
import { registerXmtpIdentifierSchema } from "../validation/schemas.js"
import type { AppAttestVerifier } from "../services/AppAttestVerifier.js"
import type { XmtpRegistryStore } from "../stores/XmtpRegistryStore.js"

export interface RegisterRouterOptions {
  rateLimit?: boolean
}

/**
 * Derive the App Attest challenge hash from the request fields.
 *
 * Returns base64 to match the rest of the mobile App Attest surface
 * (`TagAttestService` passes base64 to the iOS `DCAppAttestService.attestKey`
 * native call). Both client and server must use identical encoding for
 * attestation verification to succeed.
 *
 * Exported so tests can compute the same hash the server expects without
 * duplicating the string format.
 */
export function deriveRegistrationChallenge(args: {
  tagHash: string
  xmtpAddress: string
  xmtpInboxId?: string
}): string {
  const preimage =
    `OBSIDION_XMTP_REGISTRY_V1:REGISTER:` +
    `${args.tagHash}:${args.xmtpAddress}:${args.xmtpInboxId ?? ""}`
  return createHash("sha256").update(Buffer.from(preimage, "utf-8")).digest("base64")
}

export function createRegisterRouter(
  appAttestVerifier: AppAttestVerifier,
  registryStore: XmtpRegistryStore,
  options: RegisterRouterOptions = {},
): Router {
  const router = Router()

  const rateLimitMiddleware =
    options.rateLimit === false
      ? []
      : [
          rateLimit({
            windowMs: 15 * 60 * 1000,
            max: 10,
            message: { error: "Too many registration requests" },
          }),
        ]

  router.post(
    "/register",
    ...rateLimitMiddleware,
    validateRequest(registerXmtpIdentifierSchema, "body"),
    async (req: Request, res: Response) => {
      try {
        const { tagHash, xmtpAddress, xmtpInboxId, attestation, keyId } = req.body

        const clientDataHash = deriveRegistrationChallenge({ tagHash, xmtpAddress, xmtpInboxId })

        if (appAttestVerifier.isEnabled()) {
          const attestResult = await appAttestVerifier.verifyAttestation(
            attestation,
            clientDataHash,
            keyId,
          )
          if (!attestResult) {
            res.status(401).json({ error: "App Attest verification failed" })
            return
          }
        }

        const result = await registryStore.register({
          tagHash,
          xmtpAddress,
          xmtpInboxId,
          appAttestKeyId: keyId,
        })

        switch (result.kind) {
          case "registered":
            res.status(201).json({
              ok: true,
              status: "registered",
              id: result.record.id,
              xmtpAddress: result.record.xmtpAddress,
              xmtpInboxId: result.record.xmtpInboxId,
            })
            return
          case "updated":
            res.status(200).json({
              ok: true,
              status: "updated",
              id: result.record.id,
              xmtpAddress: result.record.xmtpAddress,
              xmtpInboxId: result.record.xmtpInboxId,
            })
            return
          case "conflict-tag":
            res.status(409).json({
              error: "Tag is already registered by another device",
              code: "TAG_OWNED_ELSEWHERE",
            })
            return
          case "conflict-attest-key":
            res.status(409).json({
              error: "App Attest key is already bound to a different tag",
              code: "ATTEST_KEY_ALREADY_BOUND",
            })
            return
        }
      } catch (err) {
        console.error("[POST /register] error:", err)
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
      }
    },
  )

  return router
}
