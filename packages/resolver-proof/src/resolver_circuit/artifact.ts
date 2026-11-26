import type { CompiledCircuit } from '@aztec-foundation/noir-noir_js';
import ResolverCircuitJson from '@obsidion/contracts/artifacts/target/resolver_circuit/resolver_circuit.json' with { type: 'json' };

import { createRequire } from 'node:module';

export const ResolverCircuit = ResolverCircuitJson as unknown as CompiledCircuit;

/** The pinned artifact on disk; the native solver reads it directly. */
export const ResolverCircuitPath = createRequire(import.meta.url).resolve(
  '@obsidion/contracts/artifacts/target/resolver_circuit/resolver_circuit.json',
);
