/**
 * Operator registration of a tenant's request credential.
 *
 *   PUT /tenants/:tenantId/credential   { publicKey }   - the Ed25519 key its requests sign under
 *
 * Behind the admin token, like /auth: whoever holds this key can act as the tenant, so registering
 * one is the same class of act as connecting its mailbox. `scripts/registerCredential.ts` calls it.
 */

import { Router } from "express"
import { z } from "zod"

import { adminGate } from "../auth/router.js"
import { publicKeyFromBase64url } from "../auth/TenantKeyVerifier.js"
import type { InvoiceScannerConfig } from "../config.js"
import { HttpError, respondHttpError } from "../httpError.js"
import type { PgInvoiceStore } from "../store/PgInvoiceStore.js"
import { pathParam } from "./gate.js"
import { validateRequest } from "./validation.js"

const RegisterSchema = z.object({ publicKey: z.string().min(1).max(64) })

export interface CredentialRouterDeps {
  config: InvoiceScannerConfig
  store: Pick<PgInvoiceStore, "registerCredential">
}

export function createCredentialRouter(deps: CredentialRouterDeps): Router {
  const router = Router()

  router.put(
    "/:tenantId/credential",
    adminGate(deps.config),
    validateRequest(RegisterSchema),
    async (req, res) => {
      try {
        const { publicKey } = req.body as z.infer<typeof RegisterSchema>
        try {
          publicKeyFromBase64url(publicKey)
        } catch (err) {
          throw new HttpError(400, err instanceof Error ? err.message : "invalid public key")
        }
        const tenantId = pathParam(req, "tenantId")
        const registered = await deps.store.registerCredential(tenantId, publicKey)
        if (!registered) throw new HttpError(404, "unknown tenant")
        res.json({
          tenant: tenantId,
          publicKey: registered.publicKey,
          registeredAt: registered.registeredAt.toISOString(),
        })
      } catch (err) {
        respondHttpError(res, err, "credential")
      }
    },
  )

  return router
}
