import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

export const ResolverCircuitVk = new Uint8Array(
  readFileSync(createRequire(import.meta.url).resolve('@obsidion/contracts/artifacts/target/resolver_circuit/vk')),
);
