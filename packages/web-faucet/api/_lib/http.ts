import type { IncomingHttpHeaders } from "node:http"

export interface FaucetRequest {
  method?: string
  headers: IncomingHttpHeaders
  query: Record<string, string | string[] | undefined>
  body?: unknown
  socket?: { remoteAddress?: string }
}

export interface FaucetResponse {
  setHeader(name: string, value: string | number | readonly string[]): unknown
  status(code: number): FaucetResponse
  json(body: unknown): unknown
  redirect(status: number, location: string): unknown
}
