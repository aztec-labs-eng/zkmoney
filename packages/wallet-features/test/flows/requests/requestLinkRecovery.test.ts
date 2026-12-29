// @vitest-environment node
/** A device with only the master secret finds the request links another device published. */
import { afterEach, expect, it, vi } from "vitest"
import { createPace } from "@obsidion/core/cadence"
import { Network } from "@obsidion/core/constants"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  createRequests,
  memoryBackend,
  memoryStore,
  mintRequestLink,
  openDatabase,
  queries,
  randomCodeRequestId,
  startRuntime,
  type RequestPayments,
  type StoredRequest,
} from "@obsidion/front-core/headless"
import {
  bundledLinkLocator,
  decodeLinkFragment,
  findLinkPayloads,
  linkKeyFromSecret,
  LinkKind,
  sealLinkPayload,
} from "@obsidion/sdk"
import { codePayload } from "../../../src/flows/requests/shortRequest"
import {
  requestLinksRebuild,
  type RequestLinkRecoverySession,
} from "../../../src/flows/requests/requestLinkRecovery"
import { sessionShortLinks, type ShortLinkSession } from "../../../src/flows/requests/shortLinks"
import { CODE_LIFETIME_MS } from "../../../src/requests/codeLifetime"
import { later, sessions } from "../../../../front-core/test/engine/taskTable"

/** Fixed keys: `requestLinkKey.test.ts` pins the real derivation. */
const keyAt = (index: number) => linkKeyFromSecret(new Uint8Array(32).fill(index + 1))
const NOW = 1_800_000_000_000
const ORIGIN = "https://wallet.test"
const TOKEN = { address: "0x" + "aa".repeat(32), decimals: 18, symbol: "DAI" }
const SIPA = "0x" + "3d".repeat(20)
const ROLLUP = "0x" + "e1".repeat(20)

/** A chain holding the published links, each under its own real tag. */
function linkChain() {
  const logs = new Map<string, unknown[]>()
  const node = {
    getPrivateLogsByTags: async ({ tags }: { tags: { toString(): string }[] }) =>
      tags.map((tag) => logs.get(String(tag)) ?? []),
  }
  return {
    node: node as never,
    /** Publishes Receive's code for `amountInput` as link `index`, as the first device does. */
    async publish(index: number, amountInput: string, noteInput = "") {
      const { url, row } = mintRequestLink({
        requestId: randomCodeRequestId(),
        compact: true,
        requesterTag: "ada",
        requesterAddress: "0x" + "2c".repeat(32),
        tokenAddress: TOKEN.address,
        tokenDecimals: TOKEN.decimals,
        tokenSymbol: TOKEN.symbol,
        networkId: ROLLUP,
        baseUrl: ORIGIN,
        amountInput,
        noteInput,
        sipaAddress: SIPA,
        sipaDeployment: "0x01020304",
        durationMs: CODE_LIFETIME_MS,
        now: NOW + index,
      })
      const key = keyAt(index)
      const tags: string[] = []
      const asked = {
        getPrivateLogsByTags: async (query: { tags: { toString(): string }[] }) => {
          tags.push(...query.tags.map(String))
          return query.tags.map(() => [])
        },
      }
      await findLinkPayloads(asked as never, bundledLinkLocator, LinkKind.Request, key.seed)
      logs.set(tags[0]!, [
        {
          logData: [
            Fr.ZERO,
            ...sealLinkPayload(
              LinkKind.Request,
              key,
              codePayload({ ...row, requestId: row.id, url })!,
            ),
          ],
          txHash: "0x" + "01".repeat(32),
          blockNumber: 10,
        },
      ])
      return row
    },
  }
}

const ends: (() => void)[] = []
afterEach(() => {
  for (const end of ends.splice(0)) end()
})

/** A device signed in with the master secret alone, over `chain`. */
async function device(chain: ReturnType<typeof linkChain>) {
  const db = openDatabase(memoryBackend())
  const payments = memoryStore<RequestPayments & { loaded: boolean; failed: boolean }>({
    rows: [],
    deposits: [],
    loaded: true,
    failed: false,
  })
  const requests = createRequests({
    db,
    payments: payments.readonly,
    milestones: { reached: () => true },
  })
  const services = {
    wallet: later<unknown>("wallet"),
    contractService: later<unknown>("contractService"),
    token: later<unknown>("token"),
  }
  services.wallet.ready({ node: chain.node, networkId: ROLLUP })
  // The deployment announces links, under the bundled class.
  services.contractService.ready({ ...bundledLinkLocator, getConfiguredClassId: () => "0x01" })
  services.token.ready({ fetchTokenInformation: async () => TOKEN })
  const session = {
    db,
    requests,
    auth: { getSecretKey: async () => new Fr(7n) },
    wallet: services.wallet.service,
    contractService: services.contractService.service,
    token: services.token.service,
    network: Network.TESTNET,
    page: {
      now: () => NOW,
      config: { network: Network.TESTNET },
      platform: { links: { origin: ORIGIN, linkHost: false, requestOrigin: () => ORIGIN } },
      query: queries({
        pace: createPace(),
        visible: memoryStore(true).readonly,
        now: () => Date.now(),
      }),
    },
  } as unknown as RequestLinkRecoverySession & ShortLinkSession
  await requests.ready
  ends.push(requests.view.subscribe(() => {}))
  const h = sessions(startRuntime)
  h.tasks.push(...requestLinksRebuild(session, (_secret, _networkId, index) => keyAt(index)))
  ends.push(h.end)
  return { session, requests, payments, start: h.start, stop: h.stop }
}

/** The first read of a tag loads the hash WASM, which outlasts the 1s default on a busy host. */
const eventually = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 30_000 })

const paying = (row: StoredRequest) => ({
  id: "0xpay",
  action: "receive" as const,
  status: "success" as const,
  timestamp: NOW,
  txHash: "0x" + "ab".repeat(32),
  from: "",
  requestId: row.id,
  amountAtomic: BigInt(row.amountAtomic),
  token: { ...TOKEN, name: "DAI", logo: "" },
})

it("rebuilds a published link's request, and a payment carrying its id marks it paid", async () => {
  const chain = linkChain()
  const row = await chain.publish(0, "12.5", "lunch")
  const { requests, payments, start } = await device(chain)
  start()
  await eventually(() => expect(requests.view.get()).toHaveLength(1))
  const [found] = requests.view.get()
  expect(found).toMatchObject({
    id: row.id,
    direction: "outgoing",
    status: "pending",
    amountAtomic: row.amountAtomic,
    tokenAddress: TOKEN.address,
    tokenDecimals: TOKEN.decimals,
    asset: TOKEN.symbol,
    note: "lunch",
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    sipaAddress: SIPA,
    linkIndex: 0,
  })
  const seed = decodeLinkFragment(found!.shortLink!.split("#")[1]!)?.seed
  expect(seed).toEqual(keyAt(0).seed)

  payments.update((read) => ({ ...read, rows: [paying(row)] as never }))
  expect(requests.view.get()).toMatchObject([{ id: row.id, status: "fulfilled" }])
})

it("saves only the newest link open, and an older one still turns paid", async () => {
  const chain = linkChain()
  const older = await chain.publish(0, "1")
  // Index 1 is a publish that failed and was never tried again.
  const newest = await chain.publish(2, "2")
  const { requests, payments, start } = await device(chain)
  start()
  await eventually(() => expect(requests.view.get()).toHaveLength(2))
  expect(requests.view.get()).toMatchObject([
    { id: older.id, status: "cancelled" },
    { id: newest.id, status: "pending" },
  ])
  payments.update((read) => ({ ...read, rows: [paying(older)] as never }))
  expect(requests.view.get()).toMatchObject([
    { id: older.id, status: "fulfilled" },
    { id: newest.id, status: "pending" },
  ])
})

it("a newer link found in a later session cancels the one recovered before it", async () => {
  const chain = linkChain()
  const first = await chain.publish(0, "1")
  const { requests, start, stop } = await device(chain)
  start()
  await eventually(() => expect(requests.view.get()).toMatchObject([{ status: "pending" }]))
  stop()
  const second = await chain.publish(1, "2")
  start()
  await eventually(() => expect(requests.view.get()).toHaveLength(2))
  expect(requests.view.get()).toMatchObject([
    { id: first.id, status: "cancelled" },
    { id: second.id, status: "pending" },
  ])
})

it("leaves a request this device holds as it is", async () => {
  const chain = linkChain()
  const row = await chain.publish(0, "1")
  const last = await chain.publish(1, "2")
  const { requests, start } = await device(chain)
  await requests.add({ ...row, linkIndex: 0 })
  await requests.cancel(row.id, NOW)
  const held = await requests.get(row.id)
  start()
  await eventually(async () => expect(await requests.get(last.id)).toBeDefined())
  expect(await requests.get(row.id)).toEqual(held)
})

it("gives each open request the index saved on it, and another request the next one", async () => {
  const chain = linkChain()
  const { session, requests } = await device(chain)
  const row = await chain.publish(9, "1")
  await requests.add({ ...row, id: "0x01", linkIndex: 4 })
  await requests.add({ ...row, id: "0x02", linkIndex: 5, shortLink: "https://wallet.test/s" })
  await requests.add({ ...row, id: "0x03", linkIndex: 6, status: "cancelled" })
  const links = sessionShortLinks(session, requests)
  const [taken, published, cancelled, another] = ["0x01", "0x02", "0x03", "0x04"].map((id) => {
    const view = links.of(id)
    ends.push(view.subscribe(() => {}))
    return view
  })
  await eventually(() => expect(another!.get()).toMatchObject({ index: 7, status: "idle" }))
  expect(taken!.get()).toMatchObject({ index: 4, status: "idle" })
  expect(published!.get()).toMatchObject({ index: 5, status: "ready" })
  expect(cancelled!.get()).toMatchObject({ index: 7, status: "idle" })
})

it("reads on past one pass's budget, with one link left open and the next index free", async () => {
  const chain = linkChain()
  // Each lies in a window of its own, past the four windows one pass reads.
  const indexes = [31, 62, 93, 124, 155]
  const rows: StoredRequest[] = []
  for (const index of indexes) rows.push(await chain.publish(index, "1"))
  const { session, requests, start } = await device(chain)
  start()
  await eventually(() => expect(requests.view.get()).toHaveLength(indexes.length))
  expect(requests.view.get().filter((r) => r.status === "pending")).toMatchObject([
    { id: rows.at(-1)!.id },
  ])

  const next = sessionShortLinks(session, requests).of("another")
  ends.push(next.subscribe(() => {}))
  await eventually(() => expect(next.get()?.index).toBe(156))
})
