import type { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import type { ContractFunctionInteraction } from '@aztec-labs/aztec.js/contracts';
import { Fr } from '@aztec-labs/aztec.js/fields';
import type { PrivateEventFilter, Wallet } from '@aztec-labs/aztec.js/wallet';
import type { EventMetadataDefinition } from '@aztec-labs/stdlib/abi';

import { type Hex, toHex } from 'viem';

export interface SipaEvent {
  sharedSecretSalt: Fr;
  resweepable: boolean;
  intentHash: Hex;
}

export interface SipaNotifier {
  methods: {
    ['notify_sipa_recipient']: (
      recipient: AztecAddress,
      sharedSecretSalt: Fr,
      resweepable: boolean,
      intentHashHi: bigint,
      intentHashLo: bigint,
    ) => ContractFunctionInteraction;
  };
}

export function notifySipaRecipient(
  token: SipaNotifier,
  recipient: AztecAddress,
  event: SipaEvent,
): ContractFunctionInteraction {
  const intentHash = BigInt(event.intentHash);
  return token.methods.notify_sipa_recipient(
    recipient,
    event.sharedSecretSalt,
    event.resweepable,
    intentHash >> 128n,
    intentHash & ((1n << 128n) - 1n),
  );
}

export async function readSipaEvents(
  wallet: Pick<Wallet, 'getPrivateEvents'>,
  sipaEvent: EventMetadataDefinition,
  token: AztecAddress,
  recipient: AztecAddress,
  filter: Pick<PrivateEventFilter, 'fromBlock' | 'toBlock' | 'txHash'> = {},
): Promise<SipaEvent[]> {
  const events = await wallet.getPrivateEvents<{
    shared_secret_salt: bigint;
    resweepable: boolean;
    intent_hash_hi: bigint;
    intent_hash_lo: bigint;
  }>(sipaEvent, { ...filter, contractAddress: token, scopes: [recipient] });
  return events.map(({ event }) => ({
    sharedSecretSalt: new Fr(event.shared_secret_salt),
    resweepable: event.resweepable,
    intentHash: toHex((event.intent_hash_hi << 128n) | event.intent_hash_lo, { size: 32 }),
  }));
}
