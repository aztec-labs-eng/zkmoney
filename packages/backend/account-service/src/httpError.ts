import type { Response } from "express"
import { safeErrorDetail } from "@obsidion/service-runtime/logging"

/** Carries an HTTP status (plus optional machine-readable details) through service-layer throws. */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly options: {
      /** Extra JSON fields for the error body (e.g. a machine-readable refusal reason). */
      details?: Record<string, string>
      /** Emitted as a Retry-After header so clients back off realistically. */
      retryAfterSec?: number
    } = {},
  ) {
    super(message)
    this.name = "HttpError"
  }
}

/** Uniform router error response: HttpError → status + error + details (+ Retry-After); else 500. */
export function respondHttpError(res: Response, err: unknown, label: string): void {
  if (err instanceof HttpError) {
    console.warn(`[${label}] refused:`, err.status, err.message)
    if (err.options.retryAfterSec !== undefined) {
      res.setHeader("Retry-After", String(err.options.retryAfterSec))
    }
    res.status(err.status).json({ error: err.message, ...err.options.details })
  } else {
    console.error(`[${label}] error:`, safeErrorDetail(err))
    res.status(500).json({ error: "internal error" })
  }
}
