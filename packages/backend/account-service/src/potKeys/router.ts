/**
 * The pot-key directory: one record per bootstrap EOA naming the account's pot-signing key, so a pot
 * can seat a member before they join it. The record signs itself, so the route needs no request
 * credential. The service checks the bootstrap signature only to keep junk out; readers verify the
 * whole record against the Registry, so this service can withhold a key but never forge one.
 */
import { Router, type RequestHandler } from "express"
import { recoverMessageAddress, type Hex } from "viem"
import { z } from "zod"
import { potKeyPreimage } from "@obsidion/core/constants"

import type { AccountServiceLimiters } from "../gating/rateLimiting.js"
import { HttpError, respondHttpError } from "../httpError.js"
import { validateRequest } from "../middleware/validation.js"

export const PotKeyRecordSchema = z
  .object({
    bootstrap: z.string().regex(/^0x[0-9a-f]{40}$/, "bootstrap must be a lowercased address"),
    chainId: z.number().int().positive(),
    pubkey: z.string().regex(/^0x[0-9a-f]{128}$/),
    signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
    keySignature: z.string().regex(/^0x[0-9a-f]{128}$/),
  })
  .strict()

export type PotKeyRecord = z.infer<typeof PotKeyRecordSchema>

export interface PotKeyStore {
  /** Replaces any record under the same bootstrap. */
  put(record: PotKeyRecord): Promise<void>
  get(bootstrap: string): Promise<PotKeyRecord | null>
}

export class MemoryPotKeyStore implements PotKeyStore {
  private readonly records = new Map<string, PotKeyRecord>()
  async put(record: PotKeyRecord): Promise<void> {
    this.records.set(record.bootstrap, { ...record })
  }
  async get(bootstrap: string): Promise<PotKeyRecord | null> {
    return this.records.get(bootstrap) ?? null
  }
}

const Lookup = z.object({
  bootstrap: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/)
    .transform((v) => v.toLowerCase()),
})

export function createPotKeyRouter(
  store: PotKeyStore,
  chainId: bigint,
  limiters: Pick<AccountServiceLimiters, "potKeyPublish" | "potKeyLookup">,
): Router {
  const router = Router()

  const publish: RequestHandler = async (req, res) => {
    try {
      const record = req.body as PotKeyRecord
      if (BigInt(record.chainId) !== chainId) throw new HttpError(400, "wrong_chain")
      const signer = await recoverMessageAddress({
        message: potKeyPreimage(record.chainId, record.pubkey),
        signature: record.signature as Hex,
      }).catch(() => null)
      if (signer?.toLowerCase() !== record.bootstrap) throw new HttpError(401, "bad_signature")
      await store.put(record)
      res.json({ ok: true })
    } catch (err) {
      respondHttpError(res, err, "domain/pot-key")
    }
  }

  const lookup: RequestHandler = async (req, res) => {
    try {
      const record = await store.get(String(req.params.bootstrap))
      if (!record) throw new HttpError(404, "not_found")
      res.json(record)
    } catch (err) {
      respondHttpError(res, err, "domain/pot-key")
    }
  }

  router.post("/pot-key", limiters.potKeyPublish, validateRequest(PotKeyRecordSchema), publish)
  router.get(
    "/pot-key/:bootstrap",
    limiters.potKeyLookup,
    validateRequest(Lookup, "params"),
    lookup,
  )
  return router
}
