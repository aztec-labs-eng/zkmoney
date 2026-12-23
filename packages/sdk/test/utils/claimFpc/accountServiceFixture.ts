/**
 * The account-service, which signs the NameClaims a ClaimFPC's gate takes, in this process. Its
 * Postgres is PGlite and it answers on a Unix socket, so it needs no server and takes no port.
 */
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { request as httpRequest, type IncomingMessage } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { json } from "node:stream/consumers"
import { BOOTSTRAP_SIGNATURE_HEADER } from "@obsidion/core/constants"
import { sha256, toBytes, type PrivateKeyAccount } from "viem"

import { createApp } from "../../../../backend/account-service/app.js"
import type { AccountServiceConfig } from "../../../../backend/account-service/src/config.js"
import { accountServiceDatabase } from "../../../../backend/account-service/test/harness/pglite.js"

/** The domain the service's blocklist is composed for. */
const ENS_DOMAIN = "sandbox.oxide"

export type AccountServiceFixture = Awaited<ReturnType<typeof startAccountService>>

export async function startAccountService(config: AccountServiceConfig) {
  const database = await accountServiceDatabase(ENS_DOMAIN)
  const pool = database as never
  const { app, shutdown } = await createApp(config, { pools: { ledger: pool, limiter: pool } })
  const directory = mkdtempSync(join(tmpdir(), "account-service-"))
  const socketPath = join(directory, "http.sock")
  const server = app.listen(socketPath)
  await once(server, "listening")

  return {
    /** POSTs `body` to the gated route at `path`, with `signer`'s signature over its `preimage`. */
    async post(
      path: string,
      { signer, preimage, body }: { signer: PrivateKeyAccount; preimage: string; body: object },
    ): Promise<{ status: number | undefined; json: unknown }> {
      const request = httpRequest({
        socketPath,
        path,
        method: "POST",
        agent: false,
        headers: {
          "content-type": "application/json",
          [BOOTSTRAP_SIGNATURE_HEADER]: await signer.sign({ hash: sha256(toBytes(preimage)) }),
        },
      })
      request.end(JSON.stringify(body))
      const [response] = (await once(request, "response")) as [IncomingMessage]
      return { status: response.statusCode, json: await json(response) }
    },

    async stop(): Promise<void> {
      server.close()
      await once(server, "close")
      await shutdown()
      await database.db.close()
      rmSync(directory, { recursive: true, force: true })
    },
  }
}
