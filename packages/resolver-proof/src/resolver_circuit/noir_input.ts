import type { ResolutionProofInput } from './types.js';

/* eslint-disable camelcase */

export function buildResolutionNoirInput(input: ResolutionProofInput): Record<string, unknown> {
  // Keys and nesting must match packages/contracts/circuits/resolver_circuit/src/main.nr.
  return {
    shared_secret: input.sharedSecret.toString(),
    nonce: input.nonce.toString(),
    account: { inner: input.account.toString() },
    user_l2_address: { inner: input.userL2Address.toString() },
    day: input.day.toString(),
  };
}
