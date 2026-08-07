import type { AddressInfo } from "node:net"
import type { Express } from "express"

/** Ephemeral-port server for route tests; resolves only after the close callback so sockets never leak between suites. */
export async function withServer(app: Express, fn: (base: string) => Promise<void>): Promise<void> {
  const server = app.listen(0)
  await new Promise((r) => server.once("listening", r))
  const port = (server.address() as AddressInfo).port
  try {
    await fn(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}
