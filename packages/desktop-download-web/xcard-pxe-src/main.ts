// Probe: can a PXE boot, register a view-only account and keep up with the chain inside an X Player Card?
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { Fr } from "@aztec/aztec.js/fields"
import { createLogger } from "@aztec/foundation/log"
import { AztecSQLiteOPFSStore } from "@aztec/kv-store/sqlite-opfs"
import { createPXE, getPXEConfig } from "@aztec/pxe/client/lazy"
import { deriveKeys } from "@aztec/stdlib/keys"

const NODE_URL = "https://v5.testnet.rpc.aztec-labs.com"
const RESYNC_MS = 10_000

const list = document.getElementById("steps")!
const t0 = performance.now()
const secs = (ms: number) => `${(ms / 1000).toFixed(2)}s`
const heap = () => {
  const m = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory
  return m ? ` · ${Math.round(m.usedJSHeapSize / 1e6)} MB heap` : ""
}

async function step<T>(label: string, run: () => Promise<T>, detail?: (v: T) => string): Promise<T> {
  const li = document.createElement("li")
  li.className = "run"
  li.innerHTML = `<span>${label}</span><b>running</b>`
  list.append(li)
  const start = performance.now()
  try {
    const value = await run()
    li.className = "ok"
    li.querySelector("b")!.textContent = `${secs(performance.now() - start)}${detail ? ` · ${detail(value)}` : ""}${heap()}`
    return value
  } catch (e) {
    li.className = "fail"
    li.querySelector("b")!.textContent = "failed"
    document.getElementById("err")!.textContent = `${label}: ${e instanceof Error ? e.message : String(e)}`
    throw e
  }
}

async function opfs(): Promise<string> {
  try {
    if (typeof navigator.storage?.getDirectory !== "function") return "no API"
    await navigator.storage.getDirectory()
    return "yes"
  } catch {
    return "refused"
  }
}

/** Runs `n` workers on the same busy loop at once; their wall time against one worker's gives the parallelism. */
async function parallelWorkers(n: number): Promise<number> {
  const src = "onmessage=()=>{let x=0;const end=performance.now()+300;while(performance.now()<end)x++;postMessage(x)}"
  const url = URL.createObjectURL(new Blob([src], { type: "text/javascript" }))
  const run = async (k: number) => {
    const workers = Array.from({ length: k }, () => new Worker(url))
    const counts = await Promise.all(
      workers.map((w) => new Promise<number>((resolve) => ((w.onmessage = (e) => resolve(e.data)), w.postMessage(0)))),
    )
    workers.forEach((w) => w.terminate())
    return counts.reduce((a, c) => a + c, 0)
  }
  const one = await run(1)
  const many = await run(n)
  URL.revokeObjectURL(url)
  return many / one
}

function sharedMemory(): string {
  if (typeof SharedArrayBuffer === "undefined") return "no SharedArrayBuffer"
  try {
    new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true })
    return "yes"
  } catch {
    return "no shared wasm memory"
  }
}

async function main() {
  let framed = "no"
  try {
    framed = window.top === window ? "no" : "yes"
  } catch {
    framed = "yes"
  }
  document.getElementById("env")!.textContent = [
    `framed: ${framed}`,
    `isolated: ${self.crossOriginIsolated ? "yes" : "no"}`,
    `opfs: ${await opfs()}`,
    `cores: ${navigator.hardwareConcurrency ?? "?"}`,
    navigator.userAgent,
  ].join(" · ")

  const cores = navigator.hardwareConcurrency || 4
  await step("Wasm threads", async () => sharedMemory(), (v) => v)
  await step(`Workers in parallel (${Math.min(cores, 16)})`, () => parallelWorkers(Math.min(cores, 16)), (x) => `${x.toFixed(1)}x one worker`)

  const node = createAztecNodeClient(NODE_URL)
  const tip = await step("Reach the node", () => node.getBlockNumber(), (n) => `block ${n}`)
  // In memory, like a card opened with cleared storage.
  const store = await step("Open the store", () =>
    AztecSQLiteOPFSStore.open(createLogger("xcard:pxe:data"), undefined, true),
  )
  const pxe = await step("Boot the PXE", () =>
    createPXE(node, { ...getPXEConfig(), proverEnabled: false, autoSync: false }, { store }),
  )
  await step("Register a view-only account", async () => {
    const keys = await deriveKeys(Fr.random())
    return pxe.registerAccount(
      {
        masterNullifierHidingSecretKey: keys.masterNullifierHidingSecretKey,
        masterIncomingViewingSecretKey: keys.masterIncomingViewingSecretKey,
        masterOutgoingViewingSecretKey: keys.masterOutgoingViewingSecretKey,
        masterTaggingSecretKey: keys.masterTaggingSecretKey,
        masterMessageSigningPublicKey: keys.masterMessageSigningPublicKey,
        masterFallbackPublicKey: keys.masterFallbackPublicKey,
      },
      Fr.random(),
    )
  })
  await step(
    "Sync to the tip",
    async () => {
      await pxe.sync()
      return (await pxe.getSyncedBlockHeader()).getBlockNumber()
    },
    (n) => `block ${n} of ${tip}`,
  )
  const ready = document.createElement("li")
  ready.className = "ok"
  ready.innerHTML = `<span>Ready from cold</span><b>${secs(performance.now() - t0)}</b>`
  list.append(ready)

  const live = document.createElement("li")
  live.className = "run"
  live.innerHTML = `<span>Keeping up</span><b>waiting</b>`
  list.append(live)
  let rounds = 0
  setInterval(async () => {
    const start = performance.now()
    try {
      await pxe.sync()
      const n = (await pxe.getSyncedBlockHeader()).getBlockNumber()
      rounds += 1
      live.className = "ok"
      live.querySelector("b")!.textContent = `sync ${rounds}: ${secs(performance.now() - start)} · block ${n}${heap()}`
    } catch (e) {
      live.className = "fail"
      live.querySelector("b")!.textContent = e instanceof Error ? e.message : String(e)
    }
  }, RESYNC_MS)
}

main().catch(() => {})
