import type { Fr } from "@aztec-labs/aztec.js/fields"
import { createPace } from "@obsidion/core/cadence"
import { memoryStore, queries, type RecoveryLogs } from "@obsidion/front-core"
import type { RecoveryEntry } from "@obsidion/sdk"

const logsOver = (load: (tag: Fr) => Promise<Fr[][]>): RecoveryLogs =>
  queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() })(
    "recoveryLogs",
    { load: async (_kind, tag) => load(tag) },
  )

/** The recovery logs of a chain that holds `posts`, each under its own tag. */
export const recoveryLogsHolding = (posts: readonly RecoveryEntry[] = []): RecoveryLogs =>
  logsOver(async (tag) => posts.filter((post) => post.tag.equals(tag)).map((post) => post.payload))

/** The recovery logs of a node that never answers a read. */
export const stalledRecoveryLogs = (): RecoveryLogs => logsOver(() => new Promise(() => {}))

/** The recovery logs of a node that answers no read. */
export const unreadRecoveryLogs = (error: Error): RecoveryLogs =>
  logsOver(() => Promise.reject(error))
