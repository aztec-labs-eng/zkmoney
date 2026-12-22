import type { EthAddress } from '@aztec-labs/foundation/eth-address';

export class UnscreenableSipaError extends Error {
  constructor(
    readonly sipa: EthAddress,
    reason: string,
  ) {
    super(`SIPA ${sipa.toString()} cannot have its funders screened: ${reason}`);
    this.name = 'UnscreenableSipaError';
  }
}
