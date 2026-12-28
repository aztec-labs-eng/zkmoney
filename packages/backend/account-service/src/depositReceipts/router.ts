import { Router, type RequestHandler } from "express"
import { z } from "zod"

import { respondHttpError } from "../httpError.js"
import { validateRequest } from "../middleware/validation.js"
import type { DepositReceiptIssuer } from "./issuer.js"

const DepositReceiptSchema = z.object({
  sweep: z.string().regex(/^0x(?:[0-9a-fA-F]{2}){4,16384}$/, "sweep must be 0x hex calldata"),
})

/**
 * POST /domain/deposit-receipt — open; the receipt that lets the ClaimFPC pay for `sweep`, a
 * registration sweep's calldata, once its deposit is on L1.
 *
 * 409 `sweep_reverts` while the sweep does not run, 409 `receipt_held` until the name may have its
 * next receipt, and 503 `receipts_full` while the cap on open receipts is reached.
 */
export function createDepositReceiptRouter(
  limiter: RequestHandler,
  issuer: Pick<DepositReceiptIssuer, "issue">,
): Router {
  return Router().post(
    "/deposit-receipt",
    limiter,
    validateRequest(DepositReceiptSchema),
    async (req, res) => {
      try {
        res.json(await issuer.issue(req.body.sweep))
      } catch (err) {
        respondHttpError(res, err, "domain/deposit-receipt")
      }
    },
  )
}
