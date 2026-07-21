// Per-generation native toolchain selection: PXE init asks for the canonical
// generation's {simulator, prover} instead of hardcoding one version's classes.
//
// The real JSI classes (@obsidion/aztec-react-native-prover / -simulator)
// resolve, via mobile pnpm.overrides, to the ONE generation whose native fork
// is compiled into this binary — the entry marked `nativeRuntime` in
// GENERATIONS. Every other generation gets a fail-loud stub, so booting a
// generation whose native fork isn't built surfaces a clear "not packaged"
// error at the toolchain lookup instead of silently handing back the wrong
// version's classes and dying later with a cryptic node RPC mismatch.
//
// Dual-runtime seam: when both generations' symbol-namespaced native forks are
// packaged, each GENERATIONS entry names its handles (`nativeHandles`) and this
// binds each JSI module to that generation's image — bb via the Nitro
// HybridObject name, acvm via an injected JSI handle, noirc ambiently (its ABI
// encode/decode has upstream @aztec/stdlib consumers, so it can't take a
// constructor arg). While single-runtime, `nativeHandles` is omitted and all
// three fall back to the shared defaults ('BBRNV5' / __acvmnative / __noircabinative).

import { BBRNPrivateKernelProver } from "@obsidion/aztec-react-native-prover"
import { ACVMRNSimulator } from "@obsidion/aztec-react-native-simulator"
import { setBbGeneration } from "@aztec/bb.js"
import { resolveAcvmNative, setAcvmGeneration } from "@aztec/noir-acvm_js"
import { setNoircGeneration } from "@aztec/noir-noirc_abi"
import { setHonkGeneration } from "../../modules/noir-prover"
import { GENERATIONS } from "@obsidion/core/constants"

export interface GenerationToolchain {
  simulator: ACVMRNSimulator
  prover: BBRNPrivateKernelProver
}

interface NativeHandles {
  bb?: string
  acvm?: string
  noirc?: string
}

// A factory may be async: the v4 kernel prover is a dynamic import (the v4 JS
// tree must not evaluate on a v5 boot). Callers `await` the result — a plain
// value awaits to itself, so sync factories (tests, v5) need no change.
type ToolchainFactory = () => GenerationToolchain | Promise<GenerationToolchain>

const factories = new Map<number, ToolchainFactory>()

// The generation the ambient native selectors (bb/acvm/noirc) are currently bound to.
// Flipped by every bind, locked or unlocked — `bindGenerationToolchainUnlocked` is the one
// place it happens, and the public entry plus the lease wrappers route through it.
let activeVersion: number | null = null

/**
 * False while a frozen generation's toolchain is ambient (a v4 exit in flight).
 * Background canonical-stack work that hashes VKs (e.g. paylink claim reconciliation)
 * must skip its pass — the wrong native fork rejects the VK ("wrong size").
 */
export function isCanonicalToolchainActive(): boolean {
  if (activeVersion === null) return true
  return GENERATIONS.find((g) => g.status === "canonical")?.version === activeVersion
}

export function registerGenerationToolchain(version: number, factory: ToolchainFactory): void {
  factories.set(version, factory)
}

/**
 * Bind without taking the lease. For code already INSIDE a lease — taking it again would wait
 * on a lock the caller holds and hang. Everything else goes through `getGenerationToolchain`.
 */
export function bindGenerationToolchainUnlocked(
  version: number,
): GenerationToolchain | Promise<GenerationToolchain> {
  const factory = factories.get(version)
  if (!factory) throw new Error(`No native toolchain registered for rollup version ${version}`)
  const result = factory()
  activeVersion = version
  return result
}

// ── Toolchain lease ──────────────────────────────────────────────────
// `setHonkGeneration` and friends mutate module-level globals, so the bound generation is
// ambient process state. A point-in-time `isCanonicalToolchainActive()` read is not enough:
// a background canonical pass can clear that check and then have the toolchain flipped to v4
// underneath it mid-flight, which yields a wrong-fork proof silently rather than throwing.
//
// Canonical jobs share the lease (they all want the same binding); a frozen window excludes
// them for its whole duration. Waiters are FIFO, so a pending frozen window is not starved by
// a steady stream of canonical passes.

const LEASE_WAIT_TIMEOUT_MS = 120_000

let frozenActive = false
let canonicalHolders = 0
type Waiter = { frozen: boolean; wake: () => void; expired: boolean }
const waiting: Waiter[] = []

function pumpWaiters(): void {
  while (waiting.length > 0) {
    const next = waiting[0]
    if (next.frozen) {
      if (frozenActive || canonicalHolders > 0) return
      waiting.shift()
      frozenActive = true
      next.wake()
    } else {
      if (frozenActive) return
      waiting.shift()
      canonicalHolders++
      next.wake()
    }
  }
}

function acquire(frozen: boolean): Promise<void> {
  const free = frozen ? !frozenActive && canonicalHolders === 0 : !frozenActive
  if (free && waiting.length === 0) {
    if (frozen) frozenActive = true
    else canonicalHolders++
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const waiter: Waiter = { frozen, wake: () => resolve(), expired: false }
    // A hung holder must not block a migration forever. Surfacing beats waiting silently:
    // the caller reports a stuck toolchain rather than presenting an exit that never starts.
    const timer = setTimeout(() => {
      waiter.expired = true
      const i = waiting.indexOf(waiter)
      if (i >= 0) waiting.splice(i, 1)
      reject(
        new Error(
          `toolchain lease: waited ${LEASE_WAIT_TIMEOUT_MS}ms for the ${
            frozen ? "frozen" : "canonical"
          } toolchain — another generation's work is not releasing`,
        ),
      )
    }, LEASE_WAIT_TIMEOUT_MS)
    waiter.wake = () => {
      clearTimeout(timer)
      resolve()
    }
    waiting.push(waiter)
  })
}

function release(frozen: boolean): void {
  if (frozen) frozenActive = false
  else canonicalHolders = Math.max(0, canonicalHolders - 1)
  pumpWaiters()
}

/**
 * Hold the frozen generation's toolchain for the whole of `fn`. Waits for in-flight canonical
 * work to drain and bars new canonical acquisitions until release. Code inside must bind via
 * `bindGenerationToolchainUnlocked`.
 */
export async function withFrozenToolchainLease<T>(version: number, fn: () => Promise<T>): Promise<T> {
  await acquire(true)
  try {
    await bindGenerationToolchainUnlocked(version)
    return await fn()
  } finally {
    release(true)
  }
}

/**
 * Hold the canonical toolchain for the whole of a background pass, so a migration cannot flip
 * the binding mid-flight. Shared with other canonical jobs.
 */
export async function withCanonicalToolchainLease<T>(fn: () => Promise<T>): Promise<T> {
  await acquire(false)
  try {
    return await fn()
  } finally {
    release(false)
  }
}

/**
 * The PXE-init seam's single version branch for native proving. Takes the lease around the
 * bind, so a caller outside any leased section cannot rebind under one that is running.
 */
export async function getGenerationToolchain(version: number): Promise<GenerationToolchain> {
  const canonical = GENERATIONS.find((g) => g.status === "canonical")?.version === version
  await acquire(!canonical)
  try {
    return await bindGenerationToolchainUnlocked(version)
  } finally {
    release(!canonical)
  }
}

/**
 * Build the real native toolchain, binding each JSI module to this generation's
 * handle when the manifest names one; otherwise the single-runtime defaults.
 * bb → Nitro HybridObject name (prover), acvm → injected JSI handle (simulator),
 * noirc → ambient active-generation selector (upstream consumers). The same
 * handles bind the honk path (App Attest / exit UltraHonk) via setHonkGeneration,
 * so both proving paths track one generation's native fork.
 */
function makeNativeToolchain(
  handles?: NativeHandles,
  stack?: string,
): GenerationToolchain | Promise<GenerationToolchain> {
  if (handles?.noirc) setNoircGeneration(handles.noirc)
  // Ambient bb handle: upstream consumers (PXE VK hashing, foundation crypto) construct
  // Barretenberg without a name — point the no-arg default at this generation's image.
  if (handles?.bb) setBbGeneration(handles.bb)
  // Ambient acvm handle: noir_js's executeProgram (v4 refund circuits) can't inject one.
  if (handles?.acvm) setAcvmGeneration(handles.acvm)
  setHonkGeneration({ bb: handles?.bb, acvm: handles?.acvm })
  const simulator = new ACVMRNSimulator(handles?.acvm ? resolveAcvmNative(handles.acvm) : undefined)
  if (stack === "v4") {
    // Kernel-prover JS follows the generation too: the live class bundles the
    // nightly kernel ABIs + witness conversion (143-field VKs), but a v4 tx
    // carries 127-field VKs and 4.3.0 kernel input shapes. Prove with the
    // vendored v4 impl (generations/v4/prover via prover-mobile-v4). Sync
    // require (not import()) — Expo 55/RN 0.83 Metro async chunks never get
    // HMRClient.setup() and crash PXE/migration boot in dev.
    return Promise.resolve()
      .then(() => require("../../../obsidion/prover-mobile-v4/src/index.js"))
      .then(({ BBRNPrivateKernelProverV4 }) => ({
        simulator,
        prover: new BBRNPrivateKernelProverV4(
          simulator,
          handles?.bb,
        ) as unknown as BBRNPrivateKernelProver,
      }))
  }
  const prover = new BBRNPrivateKernelProver(simulator, undefined, handles?.bb ?? "BBRNV5")
  return { simulator, prover }
}

type ToolchainGen = {
  version: number
  nativeRuntime?: boolean
  nativeHandles?: NativeHandles
  /** Generation stack ("v4" | "v5") — selects the kernel-prover JS lineage. */
  stack?: string
}

/**
 * Register the real toolchain for each generation marked `nativeRuntime`
 * (binding its `nativeHandles`), a fail-loud stub for the rest. `makeReal` is
 * injectable so the registry logic is testable without the native modules.
 */
export function registerToolchains(
  generations: readonly ToolchainGen[],
  makeReal: (gen: ToolchainGen) => GenerationToolchain | Promise<GenerationToolchain> = (gen) =>
    makeNativeToolchain(gen.nativeHandles, gen.stack),
): void {
  for (const gen of generations) {
    if (gen.nativeRuntime) {
      registerGenerationToolchain(gen.version, () => makeReal(gen))
    } else {
      registerGenerationToolchain(gen.version, () => {
        throw new Error(
          `Native proving runtime for rollup version ${gen.version} is not packaged in this ` +
            `binary — only a generation with a compiled native fork can prove on device. Build ` +
            `its native fork and set nativeRuntime on its GENERATIONS entry (see the v4 native-fork plan).`,
        )
      })
    }
  }
}

registerToolchains(GENERATIONS)
