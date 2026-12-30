// A signed-in Session that can make a split, over in-memory Stores and a chain that holds none yet.
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import {
  createOperations,
  createRequests,
  createSplits,
  memoryBackend,
  memoryStore,
  openDatabase,
  type Session,
} from "@obsidion/front-core/headless"
import { bundledLinkLocator } from "@obsidion/sdk"

const service = <T>(value: T) => ({
  ...memoryStore({ status: "ready", value }).readonly,
  ready: async () => value,
})

/** The Session of @alice, whose prover never finishes, so a publish stays local until a test says. */
export async function splitSession() {
  const db = openDatabase(memoryBackend())
  const operations = createOperations({ db, now: Date.now })
  const payments = memoryStore({ rows: [], deposits: [], loaded: true, failed: false }).readonly
  const requests = createRequests({ db, payments, milestones: { reached: () => true } })
  const splits = createSplits({ db })
  await Promise.all([operations.ready, requests.ready, splits.ready])
  const token = { address: `0x${"1b".repeat(32)}`, decimals: 6, symbol: "USDC" }
  const node = {
    getPrivateLogsByTags: async ({ tags }: { tags: unknown[] }) => tags.map(() => []),
  }
  const never = () => new Promise(() => {})
  const session = {
    db,
    operations,
    requests,
    splits,
    identity: memoryStore({ value: { handle: "alice" } }).readonly,
    feed: memoryStore({}).readonly,
    auth: { getSecretKey: async () => new Fr(7n) },
    token: service({ fetchTokenInformation: async () => token }),
    wallet: service({ node, networkId: "sandbox" }),
    contractService: service(bundledLinkLocator),
    account: service({}),
    network: "sandbox",
    page: {
      now: Date.now,
      prover: { runUserFlow: never, runBackground: never },
      platform: {
        telemetry: { event: () => {} },
        passkey: { isCancelled: () => false },
        links: { requestOrigin: () => "https://wallet.test" },
      },
    },
  } as unknown as Session
  return { session, operations }
}
