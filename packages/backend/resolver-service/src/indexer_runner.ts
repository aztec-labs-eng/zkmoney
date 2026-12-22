import { createLogger } from "@aztec-labs/foundation/log"

import { redactedHttp } from "@obsidion/l1-contracts/redacted_http.js"

import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http"
import { createPublicClient } from "viem"

import type { IndexerConfig } from "./config.js"
import { createStore } from "./create_store.js"
import {
  type HandoverIndexDeps,
  type HandoverIndexOptions,
  indexHandovers,
} from "./handover_index.js"
import { sendJson } from "./send_json.js"

/** The path the Lambda Web Adapter posts each scheduled event to (its `AWS_LWA_PASS_THROUGH_PATH` default). */
const INDEXER_EVENTS_PATH = "/events"

export type RunningIndexer = {
  server: Server
  port: number
  close: () => Promise<void>
}

/** The indexer with its store. */
export type RunningIndexerService = {
  indexer: RunningIndexer
  stop: () => Promise<void>
}

async function handle(
  deps: HandoverIndexDeps,
  options: HandoverIndexOptions,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  req.resume()
  if (req.method === "GET" && req.url === "/health") {
    return sendJson(res, 200, { status: "ok" })
  }
  if (req.method !== "POST" || req.url !== INDEXER_EVENTS_PATH) {
    return sendJson(res, 404, { message: "not found" })
  }
  try {
    const run = await indexHandovers(deps, options)
    sendJson(res, 200, {
      ...run,
      fromBlock: run.fromBlock.toString(),
      cursor: run.cursor?.toString() ?? null,
    })
  } catch (err) {
    deps.log.error(`handover index run failed: ${(err as Error).message}`)
    // The deployment maps a 500 to a failed invocation, which the indexer's error alarm counts.
    sendJson(res, 500, { message: (err as Error).message })
  }
}

/**
 * The handover indexer as the Lambda Web Adapter runs it: each POST to {@link INDEXER_EVENTS_PATH}, one per scheduled
 * event, runs one {@link indexHandovers}, and GET /health answers the adapter's readiness check.
 */
export async function startIndexer(
  config: Pick<IndexerConfig, "httpHost" | "httpPort">,
  deps: HandoverIndexDeps,
  options: HandoverIndexOptions = {},
): Promise<RunningIndexer> {
  const server = createServer((req, res) => {
    void handle(deps, options, req, res).catch((err) =>
      deps.log.error(`indexer error: ${(err as Error).message}`),
    )
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(config.httpPort, config.httpHost, () => {
      server.off("error", reject)
      resolve()
    })
  })
  const address = server.address()
  const port = typeof address === "object" && address ? address.port : config.httpPort
  deps.log.info(`handover indexer listening on http://${config.httpHost}:${port}`)
  return {
    server,
    port,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  }
}

/** The handover indexer on the shared SQL store, as the indexer Lambda runs it. */
export async function runIndexer(config: IndexerConfig): Promise<RunningIndexerService> {
  const store = await createStore(config)
  try {
    const publicClient = createPublicClient({ transport: redactedHttp(config.l1RpcUrl) })
    const log = createLogger("oxide:resolver:indexer")
    const indexer = await startIndexer(config, { config, publicClient, store, log })
    return {
      indexer,
      stop: async () => {
        await indexer.close()
        await store.close()
      },
    }
  } catch (err) {
    await store.close()
    throw err
  }
}
