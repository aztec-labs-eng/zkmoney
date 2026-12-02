// A world is one light node and its L1, in this process, and on request a second light node on the L1's other
// rollup (`otherRollup`). Code in this process reaches them through routed
// URLs (fetchRoutes.ts, no port); a browser reaches the same handlers through its context's routes (`dispatch`).
// A snapshot restores into the same world, behind the same URLs.
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { jsonStringify } from "@aztec-labs/foundation/json-rpc"
import { createNamespacedSafeJsonRpcServer } from "@aztec-labs/foundation/json-rpc/server"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { AztecNodeApiSchema, AztecNodeDebugApiSchema } from "@aztec-labs/stdlib/interfaces/client"
import { jsonRpcHandler, route, routeOrigin, unroute } from "./fetchRoutes.js"
import { startLightL1, type LightL1 } from "./l1.js"
import { createLightNode, type LightAztecNode, type LightNode } from "./lightNode.js"
import type { LightWorld } from "./snapshots.js"
import { spanMethods } from "./spans.js"

export interface World extends LightWorld {
  l1: LightL1
  /** The node every caller holds; a restore swaps the light node behind it. */
  node: LightAztecNode
  /** In-process URLs for the node and L1 (this process only). */
  nodeUrl: string
  l1Url: string
  timings: Record<string, number>
  /** Also routes the node and L1 at these fixed origins (an E2E world's placeholders); returns the unroute. */
  routeAt(origins: { node: string; l1: string }): () => void
  /**
   * A light node on the L1 fixture's second rollup, started on first call and kept until the world stops: another
   * Aztec deployment on the same L1, with its own registry, for a migration between rollups. A restore stops it,
   * as its rollup's L1 state goes back with the snapshot, and the next call starts a fresh one. `funded` applies to the
   * call that starts it: the accounts its genesis funds, as {@link startWorld}'s.
   */
  otherRollup(opts?: {
    funded?: AztecAddress[]
  }): Promise<{ node: LightAztecNode; nodeUrl: string }>
  /** Called once state may have changed: after an L1 block or an L2 block, a burst coalesced into one call. */
  onChange(listener: () => void): () => void
  stop(): Promise<void>
}

/**
 * `inclusionDelayMs`: how long each node this world runs leaves an accepted tx pending (LightAztecNode). `funded`: the
 * accounts its node's genesis funds besides the initial test accounts, for a test that sends from accounts of its own.
 */
export async function startWorld(
  opts: { inclusionDelayMs?: number; funded?: AztecAddress[] } = {},
): Promise<World> {
  const l1 = await startLightL1()
  const changeListeners = new Set<() => void>()
  let changePending = false
  const changed = () => {
    if (changePending || changeListeners.size === 0) return
    changePending = true
    setTimeout(() => {
      changePending = false
      changeListeners.forEach((listener) => listener())
    })
  }
  let offL1 = l1.chain.onBlock(changed)
  const configured = (next: LightNode) => {
    next.node.inclusionDelayMs = opts.inclusionDelayMs ?? 0
    next.node.onBlock(changed)
    return next
  }
  let light: LightNode = configured(await createLightNode(l1, undefined, opts.funded))
  const current = new Proxy({} as LightAztecNode, {
    get: (_target, key) => {
      const value = Reflect.get(light.node, key, light.node)
      return typeof value === "function" ? value.bind(light.node) : value
    },
    has: (_target, key) => key in light.node,
  })
  const node = spanMethods(current, "node")
  const answerNode = answerer(node)
  const nodeUrl = await route("node", answerNode)
  const routed: (() => void)[] = []
  let other: Promise<{ light: LightNode; nodeUrl: string }> | undefined
  const stopOther = async () => {
    const running = other
    other = undefined
    if (!running) return
    const { light: stopping, nodeUrl: url } = await running
    unroute(url)
    await stopping.stop()
  }

  return {
    l1,
    node,
    nodeUrl,
    l1Url: l1.url,
    get timings() {
      return light.timings
    },
    async snapshot(dir) {
      await mkdir(dir, { recursive: true })
      const state = await light.snapshot(join(dir, "node"))
      await writeFile(join(dir, "node.json"), JSON.stringify(state))
      await writeFile(join(dir, "l1.json"), JSON.stringify(l1.snapshot()))
    },
    async restore(dir) {
      const previous = light
      await l1.restore(JSON.parse(await readFile(join(dir, "l1.json"), "utf8")))
      offL1()
      offL1 = l1.chain.onBlock(changed)
      const state = JSON.parse(await readFile(join(dir, "node.json"), "utf8"))
      light = configured(await createLightNode(l1, { dir: join(dir, "node"), state }, opts.funded))
      await previous.stop()
      await stopOther()
      // A snapshot's chains stop at its last blocks, and a tx anchors to the latest one: resumed with a block at the
      // wall clock on each, as chains that kept running would be, a restored world works however old the snapshot is.
      await light.node.warpL2TimeAtLeastTo(Math.floor(Date.now() / 1000))
    },
    routeAt(origins) {
      const unrouteNode = routeOrigin(origins.node, jsonRpcHandler(answerNode))
      const unrouteL1 = routeOrigin(
        origins.l1,
        jsonRpcHandler(async (body) => ({ status: 200, body: await l1.handle(body) })),
      )
      routed.push(unrouteNode, unrouteL1)
      return () => {
        unrouteNode()
        unrouteL1()
      }
    },
    otherRollup({ funded } = {}) {
      other ??= (async () => {
        const started = configured(await createLightNode(l1.rollup(1), undefined, funded))
        return { light: started, nodeUrl: await route("node", answerer(started.node)) }
      })()
      return other.then(({ light: started, nodeUrl: url }) => ({
        node: started.node,
        nodeUrl: url,
      }))
    },
    onChange(listener) {
      changeListeners.add(listener)
      return () => changeListeners.delete(listener)
    },
    async stop() {
      changeListeners.clear()
      offL1()
      for (const unrouteOne of routed) unrouteOne()
      unroute(nodeUrl)
      await stopOther()
      await light.stop()
      await l1.close()
    },
  }
}

/** A node's JSON-RPC handlers, without the HTTP app around them: nothing listens. */
function answerer(node: LightAztecNode) {
  const rpc = createNamespacedSafeJsonRpcServer(
    {
      aztec: [node, AztecNodeApiSchema],
      node: [node, AztecNodeApiSchema],
      aztecDebug: [node, AztecNodeDebugApiSchema],
      nodeDebug: [node, AztecNodeDebugApiSchema],
    } as never,
    { http200OnError: false },
  )
  const handlers = rpc as unknown as {
    processBatch(requests: unknown[]): Promise<unknown[]>
    processRequest(request: unknown): Promise<object>
  }
  return async (body: string) => {
    const request = JSON.parse(body)
    const reply = Array.isArray(request)
      ? await handlers.processBatch(request)
      : await handlers.processRequest(request)
    return {
      status: !Array.isArray(reply) && "error" in reply ? 400 : 200,
      body: jsonStringify(reply),
    }
  }
}
