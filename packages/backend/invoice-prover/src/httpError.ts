import type { Response } from "express"

import { log } from "./logging.js"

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

/**
 * Uniform router error response.
 *
 * The error itself is never logged. A thrown value here has been in contact with the message — a
 * Zod issue, a parser complaint, a Node crypto error — and any of them can carry a fragment of it
 * in `message`. The log line gets the label, the status and the error's constructor name; the
 * caller gets the text, because the caller supplied the message in the first place.
 */
export function respondHttpError(res: Response, err: unknown, label: string): void {
  if (err instanceof HttpError) {
    // The reason is logged from `details.reason`, never from the error text: an HttpError message
    // is returned to the caller and there is nothing structural stopping a future one from being
    // built out of the message it refused.
    log("refused", {
      label,
      status: err.status,
      reason: err.options.details?.reason ?? "unspecified",
    })
    if (err.options.retryAfterSec !== undefined) {
      res.setHeader("Retry-After", String(err.options.retryAfterSec))
    }
    res.status(err.status).json({ error: err.message, ...err.options.details })
  } else {
    log("error", { label, kind: err instanceof Error ? err.name : typeof err })
    res.status(500).json({ error: "internal error" })
  }
}
