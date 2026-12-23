import { FunctionSelector } from '@aztec-labs/stdlib/abi';

import { RelayLedgerContract, getRelayLedgerArtifact } from '@obsidion/contracts';

import { describe, expect, it } from 'vitest';

import { RELAY_LEDGER_BALANCES_SLOT, RELAY_LEDGER_DEBIT_SELECTOR, RELAY_REQUESTED_EVENT } from './relay_ledger.js';

describe('the values of the pinned RelayLedger artifact', () => {
  it('names the slot of the balances map', () => {
    expect(RelayLedgerContract.storage.balances.slot.toBigInt()).toBe(RELAY_LEDGER_BALANCES_SLOT);
  });

  it('names the selector of the function that debits an app', async () => {
    const artifact = await getRelayLedgerArtifact();
    const debit = artifact.nonDispatchPublicFunctions.find(fn => fn.name === '_request_relay')!;

    const selector = await FunctionSelector.fromNameAndParameters(debit.name, debit.parameters);

    expect(RELAY_LEDGER_DEBIT_SELECTOR.equals(selector)).toBe(true);
  });

  it('describes the event of a relay request', () => {
    const { eventSelector, abiType, fieldNames } = RelayLedgerContract.events.RelayRequested;

    expect(RELAY_REQUESTED_EVENT.eventSelector.equals(eventSelector)).toBe(true);
    expect({ abiType: RELAY_REQUESTED_EVENT.abiType, fieldNames: RELAY_REQUESTED_EVENT.fieldNames }).toEqual({
      abiType,
      fieldNames,
    });
  });
});
