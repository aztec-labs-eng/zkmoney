import { type EventMetadataDefinition, EventSelector, FunctionSelector } from '@aztec-labs/stdlib/abi';

// The values of the pinned `RelayLedger` artifact that the observer needs. The artifact is too large for the Lambda
// bundle, so `relay_ledger.test.ts` checks these values against it.

/** The storage slot of the ledger's map of relay balances by app. */
export const RELAY_LEDGER_BALANCES_SLOT = 1n;

/** The selector of `_request_relay`, the public function that debits an app for a request. */
export const RELAY_LEDGER_DEBIT_SELECTOR = FunctionSelector.fromString('0xe609f672');

/** The event that the ledger emits for each relay request. */
export const RELAY_REQUESTED_EVENT: EventMetadataDefinition = {
  eventSelector: EventSelector.fromString('0x071c33ee'),
  abiType: { kind: 'struct', fields: [], path: 'RelayLedger::RelayRequested' },
  fieldNames: [],
};
