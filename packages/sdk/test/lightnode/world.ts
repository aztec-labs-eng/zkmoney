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
  node: LightAztecNode
  nodeUrl: string
  l1Url: string
  timings: Record<string, number>
  routeAt(origins: { node: string; l1: string }): () => void
  otherRollup(opts?: {
    funded?: AztecAddress[]
  }): Promise<{ node: LightAztecNode; nodeUrl: string }>
  onChange(listener: () => void): () => void
  stop(): Promise<void>
}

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
