// Per-generation native toolchain selection: PXE init asks for the canonical
// generation's {simulator, prover} instead of hardcoding one version's
// classes. Registration is sync and side-effect-free so boot order is
// unchanged — v5 registers the current JSI classes; a frozen generation's
// entry lands with its dynamic-framework toolchain.

import { BBRNPrivateKernelProver } from "@obsidion/aztec-react-native-prover"
import { ACVMRNSimulator } from "@obsidion/aztec-react-native-simulator"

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

// v5 — the current live toolchain (same classes, same construction order as
// the previous hardcoded PXE-init path).
registerGenerationToolchain(5, () => {
  const simulator = new ACVMRNSimulator()
  const prover = new BBRNPrivateKernelProver(simulator)
  return { simulator, prover }
})
