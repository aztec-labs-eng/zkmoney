import { format } from "node:util"
import express from "express"
import type { PublicClient } from "viem"
import { vi } from "vitest"

import { createL1PublicClient } from "../../src/clients.js"
import { withServer } from "./withServer.js"

/** A made-up provider API key. A log that holds it holds the keyed provider URL. */
export const PROVIDER_KEY = "TEST-ONLY-PROVIDER-KEY-1965"

/**
 * The error `read` throws through an L1 client whose keyed provider URL rate-limits every request.
 * viem quotes that URL in the error's message and in each error of its cause chain; a failure that
 * did not would let every no-key assertion pass on its own.
 */
export async function failedProviderRead(
  read: (client: PublicClient) => Promise<unknown>,
): Promise<Error> {
  const provider = express().use((_req, res) => {
    res.status(429).json({
      jsonrpc: "2.0",
      id: 1,
      error: { code: 429, message: "Your app has exceeded its compute units per second capacity." },
    })
  })
  let failure: unknown
  await withServer(provider, async (base) => {
    failure = await read(createL1PublicClient(`${base}/v2/${PROVIDER_KEY}`, 31337n)).then(
      () => undefined,
      (err: unknown) => err,
    )
  })
  if (!(failure instanceof Error)) throw new Error("the failing provider answered the read")
  if (!failure.message.includes(PROVIDER_KEY)) throw new Error("the read's error omits the key")
  return failure
}

/** Everything `run` writes through console, formatted as Node prints it. */
export async function consoleOutput(run: () => Promise<unknown>): Promise<string> {
  const lines: string[] = []
  const spies = (["error", "warn", "log", "info"] as const).map((level) =>
    vi
      .spyOn(console, level)
      .mockImplementation((...args: unknown[]) => void lines.push(format(...args))),
  )
  try {
    await run()
  } finally {
    for (const spy of spies) spy.mockRestore()
  }
  return lines.join("\n")
}
