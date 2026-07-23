/**
 * Frozen-generation (v4) wrapper for @obsidion/sdk — the v4 sibling of
 * sdk-mobile.
 *
 * Everything under this package (and under generations/v4/) is v4-origin for
 * the Metro resolver (metroResolvers/generationV4Resolver.js): its @aztec/*
 * imports — including transitive ones from inside v4 aztec.js — resolve into
 * the second physical install at generations/v4/node_modules, never onto the
 * shared v5 workspace forks.
 *
 * Deliberately NOT in pnpm.overrides: the shared app keeps resolving
 * @obsidion/sdk → sdk-mobile (v5). Only the v4 generation adapter imports this.
 */

// Re-export the pinned v4 SDK snapshot (populated in generations/v4).
export * from "@obsidion/sdk-impl-v4"

// The v4 wallet create surface the boot path drives when the canonical
// generation is stack:"v4" (wallet-mobile's v4BootWallet). Resolves into the
// 4.3.0 install: via generationV4Resolver at bundle time, via the link: deps
// in package.json at typecheck time.
export { createAztecNodeClient } from "@aztec/aztec.js/node"
export { getPXEConfig } from "@aztec/pxe/config"

// v4-realm field/point classes for the platform layer's cross-realm re-homing
// (v4BootWallet's paylink factory converts v5-decoded link params into these).
export { Fr as V4Fr, Point as V4Point } from "@aztec/aztec.js/fields"

// Frozen-v4 exit runtime (migration escape proofs) — v4-typed JS impl with a
// loose .d.ts; see exitRuntime.d.ts.
export { createV4ExitRuntime } from "./exitRuntime.js"
export type {
  CreateV4ExitRuntimeArgs,
  V4DepositCandidateDescriptor,
  V4ExitEnumeration,
  V4ExitProofMaterial,
  V4ExitRuntime,
  V4ExitUnitOutcome,
  V4PaylinkDescriptor,
} from "./exitRuntime.js"
