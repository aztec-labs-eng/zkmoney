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
// three fall back to the shared defaults ('BBRN' / __acvmnative / __noircabinative).

import { BBRNPrivateKernelProver } from "@obsidion/aztec-react-native-prover"
import { ACVMRNSimulator } from "@obsidion/aztec-react-native-simulator"
import { resolveAcvmNative } from "@aztec/noir-acvm_js"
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

type ToolchainFactory = () => GenerationToolchain

const factories = new Map<number, ToolchainFactory>()

export function registerGenerationToolchain(version: number, factory: ToolchainFactory): void {
  factories.set(version, factory)
}

/** The PXE-init seam's single version branch for native proving. */
export function getGenerationToolchain(version: number): GenerationToolchain {
  const factory = factories.get(version)
  if (!factory) throw new Error(`No native toolchain registered for rollup version ${version}`)
  return factory()
}

/**
 * Build the real native toolchain, binding each JSI module to this generation's
 * handle when the manifest names one; otherwise the single-runtime defaults.
 * bb → Nitro HybridObject name (prover), acvm → injected JSI handle (simulator),
 * noirc → ambient active-generation selector (upstream consumers). The same
 * handles bind the honk path (App Attest / exit UltraHonk) via setHonkGeneration,
 * so both proving paths track one generation's native fork.
 */
function makeNativeToolchain(handles?: NativeHandles): GenerationToolchain {
  if (handles?.noirc) setNoircGeneration(handles.noirc)
  setHonkGeneration({ bb: handles?.bb, acvm: handles?.acvm })
  const simulator = new ACVMRNSimulator(handles?.acvm ? resolveAcvmNative(handles.acvm) : undefined)
  const prover = new BBRNPrivateKernelProver(simulator, undefined, handles?.bb ?? "BBRN")
  return { simulator, prover }
}

type ToolchainGen = { version: number; nativeRuntime?: boolean; nativeHandles?: NativeHandles }

/**
 * Register the real toolchain for each generation marked `nativeRuntime`
 * (binding its `nativeHandles`), a fail-loud stub for the rest. `makeReal` is
 * injectable so the registry logic is testable without the native modules.
 */
export function registerToolchains(
  generations: readonly ToolchainGen[],
  makeReal: (gen: ToolchainGen) => GenerationToolchain = (gen) => makeNativeToolchain(gen.nativeHandles),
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
