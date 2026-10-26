/**
 * Records which script bytes a browser executes, for the measured suite map
 * (docs/ci-test-tiers.md#coverage-map). It attaches to Chromium's debugging port as a second CDP
 * client, so specs need no fixture, and follows every page, popup, frame and worker.
 *
 * V8 drops a document's coverage when it navigates away, so the collector takes coverage every
 * second and again whenever a frame starts loading. Code that runs in the last moments before a
 * target closes can still be missed.
 */

export type Interval = [start: number, end: number]

export type CoverageCapture = {
  version: 1
  /** Executed byte intervals of each script, keyed by URL. */
  scripts: Record<string, Interval[]>
  targets: number
}

type CoverageRange = { startOffset: number; endOffset: number; count: number }
type ScriptCoverage = { url: string; functions: { ranges: CoverageRange[] }[] }
type Message = { id?: number; method?: string; sessionId?: string; params?: any; result?: any }

const coveredTypes = new Set(["page", "iframe", "worker", "shared_worker", "service_worker"])
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** The intervals whose innermost range has a non-zero count. */
export function executedIntervals(functions: ScriptCoverage["functions"]): Interval[] {
  const ranges = functions
    .flatMap((fn) => fn.ranges)
    .sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset)
  const out: Interval[] = []
  const push = (start: number, end: number) => {
    if (start >= end) return
    const last = out[out.length - 1]
    if (last && last[1] >= start) last[1] = Math.max(last[1], end)
    else out.push([start, end])
  }
  // Ranges nest, so a stack of open ranges gives the innermost count at every offset.
  const stack: CoverageRange[] = []
  let at = 0
  const closeUntil = (offset: number) => {
    while (stack.length && stack[stack.length - 1]!.endOffset <= offset) {
      const top = stack.pop()!
      if (top.count > 0) push(at, top.endOffset)
      at = Math.max(at, top.endOffset)
    }
  }
  for (const range of ranges) {
    closeUntil(range.startOffset)
    const parent = stack[stack.length - 1]
    if (parent && parent.count > 0) push(at, range.startOffset)
    at = Math.max(at, range.startOffset)
    stack.push(range)
  }
  closeUntil(Number.MAX_SAFE_INTEGER)
  return out
}

export function mergeIntervals(a: Interval[], b: Interval[]): Interval[] {
  const all = [...a, ...b].sort((x, y) => x[0] - y[0])
  const out: Interval[] = []
  for (const [start, end] of all) {
    const last = out[out.length - 1]
    if (last && last[1] >= start) last[1] = Math.max(last[1], end)
    else out.push([start, end])
  }
  return out
}

export function startCoverageCollector(port: number) {
  const scripts: Record<string, Interval[]> = {}
  const sessions = new Set<string>()
  let targets = 0
  let stopped = false
  let socket: WebSocket | undefined
  let nextId = 1
  const pending = new Map<number, (message: Message) => void>()

  // A request that gets no answer resolves empty, so a lost browser never hangs teardown.
  const send = (method: string, params: object = {}, sessionId?: string) =>
    new Promise<Message>((resolve) => {
      if (socket?.readyState !== WebSocket.OPEN) return resolve({})
      const id = nextId++
      const timer = setTimeout(() => settle({}), 10_000)
      const settle = (message: Message) => {
        clearTimeout(timer)
        pending.delete(id)
        resolve(message)
      }
      pending.set(id, settle)
      socket.send(JSON.stringify({ id, method, params, sessionId }))
    })
  const settleAll = () => {
    for (const settle of [...pending.values()]) settle({})
  }

  const record = (result: ScriptCoverage[] = []) => {
    for (const script of result) {
      if (!script.url) continue
      scripts[script.url] = mergeIntervals(
        scripts[script.url] ?? [],
        executedIntervals(script.functions),
      )
    }
  }
  const take = async (sessionId: string) =>
    record((await send("Profiler.takePreciseCoverage", {}, sessionId)).result?.result)

  const autoAttach = (sessionId?: string) =>
    send(
      "Target.setAutoAttach",
      { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
      sessionId,
    )

  const attach = async ({ sessionId, targetInfo }: { sessionId: string; targetInfo: any }) => {
    if (coveredTypes.has(targetInfo.type)) {
      targets++
      sessions.add(sessionId)
      await send("Profiler.enable", {}, sessionId)
      await send("Profiler.startPreciseCoverage", { callCount: false, detailed: false }, sessionId)
      await autoAttach(sessionId)
      if (targetInfo.type === "page" || targetInfo.type === "iframe")
        await send("Page.enable", {}, sessionId)
    }
    // Every target waits for each client that auto-attached, covered or not.
    await send("Runtime.runIfWaitingForDebugger", {}, sessionId)
  }

  const onMessage = (event: MessageEvent) => {
    const message: Message = JSON.parse(String(event.data))
    if (message.id !== undefined) {
      pending.get(message.id)?.(message)
      return
    }
    if (message.method === "Target.attachedToTarget") void attach(message.params)
    if (message.method === "Target.detachedFromTarget") sessions.delete(message.params.sessionId)
    // A navigation also ends the page's workers, so take every target.
    if (message.method === "Page.frameStartedLoading") sessions.forEach((id) => void take(id))
  }

  // The browser starts with the first test, and restarts after a crash, so keep reconnecting.
  const connectLoop = async () => {
    while (!stopped) {
      try {
        const version = await fetch(`http://127.0.0.1:${port}/json/version`)
        const { webSocketDebuggerUrl } = await version.json()
        socket = new WebSocket(webSocketDebuggerUrl)
        await new Promise<void>((resolve, reject) => {
          socket!.onopen = () => resolve()
          socket!.onerror = () => reject(new Error("CDP socket failed"))
        })
        socket.onmessage = onMessage
        const closed = new Promise<void>(
          (resolve) =>
            (socket!.onclose = () => {
              settleAll()
              resolve()
            }),
        )
        await autoAttach()
        await closed
      } catch {
        await sleep(100)
      }
      sessions.clear()
      settleAll()
    }
  }
  const loop = connectLoop()
  const timer = setInterval(() => sessions.forEach((id) => void take(id)), 1000)

  return {
    async stop(): Promise<CoverageCapture> {
      clearInterval(timer)
      await Promise.all([...sessions].map(take))
      stopped = true
      socket?.close()
      await loop
      return { version: 1, scripts, targets }
    },
  }
}
