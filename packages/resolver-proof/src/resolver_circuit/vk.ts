import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

/** Sits apart from the circuit artifact so witness generation does not read the vk. */
export const ResolverCircuitVk = new Uint8Array(
  readFileSync(createRequire(import.meta.url).resolve('@obsidion/contracts/artifacts/target/resolver_circuit/vk')),
);
