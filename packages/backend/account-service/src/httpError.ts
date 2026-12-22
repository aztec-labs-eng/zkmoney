import type { Response } from "express"
import { safeErrorDetail } from "@obsidion/service-runtime/logging"

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly options: {
      details?: Record<string, string>
      retryAfterSec?: number
    } = {},
  ) {
    super(message)
    this.name = "HttpError"
  }
}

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
