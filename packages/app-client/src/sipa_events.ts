import type { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import type { PrivateEventFilter, Wallet } from '@aztec-labs/aztec.js/wallet';

import { OxideTokenContract } from '@obsidion/contracts';

import { type SipaEvent, type SipaNotifier, readSipaEvents } from './sipa_event_calls.js';

export { notifySipaRecipient, type SipaEvent } from './sipa_event_calls.js';

type Satisfies<T extends U, U> = T;
export type _BindingsSatisfyStructuralTypes = Satisfies<OxideTokenContract, SipaNotifier>;

export async function fetchSipaEvents(
  wallet: Pick<Wallet, 'getPrivateEvents'>,
  token: AztecAddress,
  recipient: AztecAddress,
  filter: Pick<PrivateEventFilter, 'fromBlock' | 'toBlock' | 'txHash'> = {},
): Promise<SipaEvent[]> {
  return await readSipaEvents(wallet, OxideTokenContract.events.SIPA, token, recipient, filter);
}
