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
// Flipped by every getGenerationToolchain call — the ONE place binding happens.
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

/** The PXE-init seam's single version branch for native proving. */
export function getGenerationToolchain(
  version: number,
): GenerationToolchain | Promise<GenerationToolchain> {
  const factory = factories.get(version)
  if (!factory) throw new Error(`No native toolchain registered for rollup version ${version}`)
  const result = factory()
  activeVersion = version
  return result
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
