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

import { BBRNPrivateKernelProver } from "@obsidion/aztec-react-native-prover"
import { ACVMRNSimulator } from "@obsidion/aztec-react-native-simulator"
import { GENERATIONS } from "@obsidion/core/constants"

export interface GenerationToolchain {
  simulator: ACVMRNSimulator
  prover: BBRNPrivateKernelProver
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

/** The bundled JSI classes for the generation whose native fork is compiled here. */
function nativeToolchain(): GenerationToolchain {
  const simulator = new ACVMRNSimulator()
  const prover = new BBRNPrivateKernelProver(simulator)
  return { simulator, prover }
}

/**
 * Register `realFactory` for the generation marked `nativeRuntime`, a fail-loud
 * stub for the rest. Pure over its args so the registry logic is testable
 * without the native modules. When a second (v4) native fork lands, mark its
 * GENERATIONS entry `nativeRuntime` and register its v4-origin factory here.
 */
export function registerToolchains(
  generations: readonly { version: number; nativeRuntime?: boolean }[],
  realFactory: ToolchainFactory,
): void {
  for (const gen of generations) {
    if (gen.nativeRuntime) {
      registerGenerationToolchain(gen.version, realFactory)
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

registerToolchains(GENERATIONS, nativeToolchain)
