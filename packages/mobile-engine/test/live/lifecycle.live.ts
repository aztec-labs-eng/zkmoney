import { spawn, type ChildProcess } from "node:child_process"
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { FunctionCall, FunctionSelector, FunctionType } from "@aztec-labs/stdlib/abi"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Gas, GasSettings } from "@aztec-labs/stdlib/gas"
import { ExecutionPayload, mergeExecutionPayloads } from "@aztec-labs/stdlib/tx"
import { bestEffortSync } from "@obsidion/core/errors"
import {
  ContractService,
  EcdsaK256AlphaAuthProvider,
  Network,
  NodeContractServiceStorage,
  ObsidionAlphaTestWallet,
  ObsidionFeeJuicePaymentMethod,
  createNode,
} from "@obsidion/sdk"
import { test } from "vitest"
import { NativePxe, devTransport } from "../../src/platform/nativePxe"

/**
 * One wallet's lifecycle on one PXE, timed step by step: open on an empty store, sync, register an
 * account and two contracts, simulate, send two transactions to inclusion, read, close, and open
 * again on the same store. PXE_KIND=rs runs the Rust PXE in a native-pxe-dev process, and ts runs
 * the TypeScript PXE in this one. Each run appends one JSON line to BENCH_OUT.
 */
const KIND = process.env.PXE_KIND === "ts" ? "ts" : "rs"
const WASM = KIND === "ts" && process.env.BB_BINARY_PATH !== undefined
const MODE = KIND === "rs" ? "rs" : WASM ? "ts-wasm" : "ts-native"
const RUN = process.env.RUN ?? "0"
const ROOT = process.env.BENCH_DIR ?? join(tmpdir(), "native-pxe-bench")
const OUT = process.env.BENCH_OUT ?? join(ROOT, "results.jsonl")
const DIR = join(ROOT, `${MODE}-${RUN}-${Date.now()}`)
const NODE_URL = process.env.NODE_URL ?? "https://testnet-v6.rpc2.aztec-labs.com"
// Staging's sponsor and claim fee contracts (https://cdn.dev.zk.money/profiles/v6/current.json).
const SPONSOR = AztecAddress.fromStringUnsafe(
  process.env.SPONSOR_FPC ?? "0x09664636bb015ffb48fbc1b7a545bae0637366536ef139099cd00b720496063a",
)
const CLAIM = AztecAddress.fromStringUnsafe(
  process.env.CLAIM_FPC ?? "0x1178b70122c426a5475f0de3ec664ede98bd1fc228e829c1cd05ae6ad5b92167",
)
const PORT = 8100 + Number(RUN)

type Pxe = Parameters<typeof ObsidionAlphaTestWallet.createWithPXE>[0]
type Phase = { ms: number; calls: Record<string, { n: number; ms: number }>; submitMs?: number }
type Node = ReturnType<typeof createNode>

const phases: Record<string, Phase> = {}
const errors: Record<string, string> = {}
const extra: Record<string, unknown> = {}
let phase = "setup"
let stepStarted = 0

function note(method: string, ms: number) {
  const p = (phases[phase] ??= { ms: 0, calls: {} })
  const c = (p.calls[method] ??= { n: 0, ms: 0 })
  c.n++
  c.ms += ms
}

/** Runs one step of the lifecycle, and keeps its time and that of each PXE call it made. */
async function step<T>(name: string, run: () => Promise<T>): Promise<T | undefined> {
  phase = name
  const started = performance.now()
  stepStarted = started
  try {
    return await run()
  } catch (e) {
    errors[name] = String(e instanceof Error ? e.message : e).slice(0, 600)
    return undefined
  } finally {
    const p = (phases[name] ??= { ms: 0, calls: {} })
    p.ms += performance.now() - started
    const calls = Object.entries(p.calls).map(([m, c]) => `${m}×${c.n}=${Math.round(c.ms)}`)
    console.log(
      `${MODE} ${name} ${Math.round(p.ms)} ms [${calls.join(" ")}]${errors[name] ? " FAILED" : ""}`,
    )
    phase = "between"
  }
}

/** The PXE, with each method call timed into the step that made it. */
function timed(pxe: Pxe): Pxe {
  return new Proxy(pxe, {
    get(target, prop, receiver) {
      const value: unknown = Reflect.get(target, prop, receiver)
      if (typeof value !== "function" || typeof prop !== "string") return value
      return (...args: unknown[]) => {
        const started = performance.now()
        const result: unknown = value.apply(target, args)
        return result instanceof Promise
          ? result.finally(() => note(prop, performance.now() - started))
          : result
      }
    },
  })
}

/**
 * The node, with its `sendTx` timed into the step, and the time from the step's start until the node
 * took the transaction kept as the step's `submitMs`: a send without the wait for a block.
 */
function submitting(node: Node): Node {
  return new Proxy(node, {
    get(target, prop, receiver) {
      const value: unknown = Reflect.get(target, prop, receiver)
      if (prop !== "sendTx" || typeof value !== "function") return value
      return async (...args: unknown[]) => {
        const started = performance.now()
        try {
          return (await value.apply(target, args)) as unknown
        } finally {
          const now = performance.now()
          note("node.sendTx", now - started)
          phases[phase]!.submitMs = now - stepStarted
        }
      }
    },
  })
}

/** Peak RSS and CPU time of this process and every process under it: the Rust PXE, or bb. */
const memory = { peakTotalMb: 0, peakByKind: {} as Record<string, number> }
const cpuByPid = new Map<number, { kind: string; s: number }>()

function sample() {
  const stats = new Map<number, string[]>()
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue
    // A process may end between the listing and the read.
    const stat = bestEffortSync("unknown", () => readFileSync(`/proc/${name}/stat`, "utf8"), "")
    if (stat) stats.set(Number(name), stat.split(") "))
  }
  const tree = new Set([process.pid])
  for (let grew = true; grew; ) {
    grew = false
    for (const [pid, [, rest]] of stats) {
      if (!tree.has(pid) && tree.has(Number(rest?.split(" ")[1]))) {
        tree.add(pid)
        grew = true
      }
    }
  }
  let total = 0
  const byKind: Record<string, number> = {}
  for (const pid of tree) {
    const status = bestEffortSync("unknown", () => readFileSync(`/proc/${pid}/status`, "utf8"), "")
    if (!status) continue
    const rss = Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? 0) / 1024
    const [head = "", rest = ""] = stats.get(pid) ?? []
    const comm = head.slice(head.indexOf("(") + 1)
    const fields = rest.split(" ")
    const kind = pid === process.pid ? "node" : comm.startsWith("native-pxe") ? "rust-pxe" : comm
    total += rss
    byKind[kind] = (byKind[kind] ?? 0) + rss
    cpuByPid.set(pid, { kind, s: (Number(fields[11]) + Number(fields[12])) / 100 })
  }
  memory.peakTotalMb = Math.max(memory.peakTotalMb, Math.round(total))
  for (const [kind, mb] of Object.entries(byKind))
    memory.peakByKind[kind] = Math.max(memory.peakByKind[kind] ?? 0, Math.round(mb))
}

/** A native-pxe-dev process, once it has opened its PXE and listens. */
function server(): Promise<ChildProcess> {
  const bin =
    process.env.NATIVE_PXE_DEV ??
    join(import.meta.dirname, "../../../mobile/native-pxe/target/release/native-pxe-dev")
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, [join(DIR, "config.json"), String(PORT)], {
      stdio: ["ignore", "ignore", "pipe"],
    })
    let tail = ""
    proc.stderr?.on("data", (data: Buffer) => {
      tail = (tail + data.toString()).slice(-4000)
      if (tail.includes("serving on")) resolve(proc)
    })
    proc.on("exit", (code) => reject(new Error(`native-pxe-dev exited with ${code}: ${tail}`)))
  })
}

function stop(proc: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    proc.removeAllListeners("exit")
    proc.on("exit", () => resolve())
    proc.kill("SIGTERM")
  })
}

test(`a wallet's lifecycle on the ${MODE} PXE`, { timeout: 3_600_000 }, async () => {
  mkdirSync(DIR, { recursive: true })
  const sampler = setInterval(sample, 200)
  const node = createNode(NODE_URL, process.env.NODE_API_KEY)
  const info = await node.getNodeInfo()
  const storage = new NodeContractServiceStorage(Network.TESTNET)
  await storage.setContractAddress("sponsorFPC", SPONSOR)
  await storage.setContractAddress("claimFpc", CLAIM)
  const networkId = info.l1ContractAddresses.rollupAddress.toString()
  const walletOptions = {
    chainInfo: { l1ChainId: info.l1ChainId, rollupVersion: info.rollupVersion },
    contractService: (n: Parameters<typeof createNode>[0] & never, p: Pxe) =>
      new ContractService(storage, n, p, Network.TESTNET, { source: "local-ledger" }),
  }
  let proc: ChildProcess | undefined
  let store: { close(): Promise<void> } | undefined

  /** Opens a PXE on the run's store: empty the first time, as the last close left it after. */
  async function open(): Promise<Pxe> {
    if (KIND === "rs") {
      if (!proc) {
        const config = process.env.NATIVE_PXE_CONFIG
        if (!config) throw new Error("NATIVE_PXE_CONFIG names no native-pxe-dev config")
        const base = JSON.parse(readFileSync(config, "utf8")) as Record<string, unknown>
        writeFileSync(
          join(DIR, "config.json"),
          JSON.stringify({ ...base, dataDirectory: join(DIR, "rs-data") }),
          { mode: 0o600 },
        )
      }
      proc = await server()
      return new NativePxe(devTransport(`http://127.0.0.1:${PORT}`)).asPxe()
    }
    const { createStore } = await import("@aztec-labs/kv-store/lmdb-v2")
    const opened = await createStore("pxe_data", 1, {
      dataDirectory: join(DIR, "ts-data"),
      dataStoreMapSizeKb: 128 * 1024 * 1024,
    })
    store = opened
    const factory = await ObsidionAlphaTestWallet.create(
      node,
      { proverEnabled: true },
      { loggers: {}, store: opened } as never,
      { ...walletOptions, networkId } as never,
    )
    return factory.pxe
  }
  async function close(pxe: Pxe) {
    if (KIND === "rs" && proc) {
      sample()
      await stop(proc)
      proc = undefined
      return
    }
    await pxe.stop()
    await store?.close()
  }
  const walletOn = (pxe: Pxe) =>
    ObsidionAlphaTestWallet.createWithPXE(
      timed(pxe),
      submitting(node),
      networkId,
      walletOptions as never,
    )

  let pxe = await step("open (cold)", open)
  if (!pxe) throw new Error(errors["open (cold)"])
  let wallet = await walletOn(pxe)
  await step("first sync (empty store)", () => wallet.pxe.sync())
  const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
  const account = await step("register account", () =>
    wallet.createObsidionAccount(Fr.random(), new EcdsaK256AlphaAuthProvider(signingKey)),
  )
  if (!account) throw new Error(errors["register account"])
  const address = account.getAddress()
  await step("register 2 contracts", async () => {
    await wallet.contractService.registerContractWithName("sponsorFPC")
    await wallet.contractService.registerContractWithName("claimFpc")
  })

  // One private call, with the sponsor contract's fee payment ahead of it.
  const sponsor = await wallet.contractService.getArtifactForContract("sponsorFPC")
  const asset = sponsor.functions.find((f) => f.name === "get_accepted_asset")!
  const call = FunctionCall.from({
    name: asset.name,
    to: SPONSOR,
    selector: await FunctionSelector.fromNameAndParameters(asset.name, asset.parameters),
    type: FunctionType.PRIVATE,
    hideMsgSender: false,
    isStatic: asset.isStatic,
    args: [],
    returnType: asset.returnTypes?.[0],
  })
  const minFees = await node.getCurrentMinFees()
  const gasSettings = GasSettings.fallback({
    maxFeesPerGas: minFees.mul(2n),
    gasLimits: Gas.from(info.txsLimits.gas),
  })
  const payload = async () =>
    mergeExecutionPayloads([
      await new ObsidionFeeJuicePaymentMethod(SPONSOR, gasSettings).getExecutionPayload(),
      new ExecutionPayload([call], [], []),
    ])
  const options = { from: address, fee: { gasSettings } } as never

  await step("simulate tx", async () => wallet.simulateTx(await payload(), options))
  const send = async () => {
    const sent = (await wallet.sendTx(await payload(), options)) as {
      receipt?: { txHash?: unknown }
    }
    const hash = sent.receipt?.txHash
    const receipt = hash ? await node.getTxReceipt(hash as never) : undefined
    extra[`${phase}: status`] = String(receipt?.status)
  }
  await step("send tx 1 (prove, submit, inclusion)", send)
  await step("sync after tx 1", () => wallet.pxe.sync())
  await step("read own notes", () =>
    pxe!.debug.getNotes({ contractAddress: address, scopes: [address] } as never),
  )
  await step("send tx 2 (prove, submit, inclusion)", send)

  const claim = await wallet.contractService.getArtifactForContract("claimFpc")
  const utility = async (name: string, args: Fr[]) => {
    const fn = claim.functions.find((f) => f.name === name)!
    return wallet.pxe.executeUtility(
      FunctionCall.from({
        name: fn.name,
        to: CLAIM,
        selector: await FunctionSelector.fromNameAndParameters(fn.name, fn.parameters),
        type: FunctionType.UTILITY,
        hideMsgSender: false,
        isStatic: false,
        args,
        returnType: fn.returnTypes?.[0],
      }),
      { scopes: [address] },
    )
  }
  const subscription = () => utility("has_subscription", [address.toField(), Fr.ZERO])
  await step("utility call (first on contract)", () => utility("is_configured", []))
  await step("utility call ×5 (warm)", async () => {
    for (let i = 0; i < 5; i++) await subscription()
  })

  await step("close", () => close(pxe!))
  pxe = await step("reopen (warm store)", open)
  if (!pxe) throw new Error(errors["reopen (warm store)"])
  wallet = await walletOn(pxe)
  await step("sync after reopen", () => wallet.pxe.sync())
  const accounts = await step("read accounts after reopen", () =>
    wallet.pxe.getRegisteredAccounts(),
  )
  extra.accountKept = accounts?.some((a) => a.address.equals(address))
  await step("utility call after reopen", subscription)
  await step("close", () => close(pxe!))

  sample()
  clearInterval(sampler)
  const cpuByKind: Record<string, number> = {}
  for (const { kind, s } of cpuByPid.values()) cpuByKind[kind] = (cpuByKind[kind] ?? 0) + s
  const round = (ms: number) => Math.round(ms)
  const result = {
    mode: MODE,
    run: RUN,
    at: new Date().toISOString(),
    phases: Object.fromEntries(
      Object.entries(phases).map(([name, p]) => [
        name,
        {
          ms: round(p.ms),
          ...(p.submitMs === undefined ? {} : { submitMs: round(p.submitMs) }),
          calls: Object.fromEntries(
            Object.entries(p.calls).map(([m, c]) => [m, { n: c.n, ms: round(c.ms) }]),
          ),
        },
      ]),
    ),
    memory,
    cpuByKind,
    errors,
    extra,
  }
  appendFileSync(OUT, JSON.stringify(result) + "\n")
})
