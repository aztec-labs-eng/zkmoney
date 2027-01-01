import { type AbiType, type EventMetadataDefinition, EventSelector, FunctionSelector } from '@aztec-labs/stdlib/abi';

// The values of the pinned `RelayLedger` artifact that the observer needs. The artifact is too large for the Lambda
// bundle, so `relay_ledger.test.ts` checks these values against it.

/** The storage slot of the ledger's map of relay balances by app. */
export const RELAY_LEDGER_BALANCES_SLOT = 1n;

/** The selector of `_request_relay`, the public function that debits an app for a request. */
export const RELAY_LEDGER_DEBIT_SELECTOR = FunctionSelector.fromString('0x71badb0c');

const FIELD: AbiType = { kind: 'field' };
const U32: AbiType = { kind: 'integer', sign: 'unsigned', width: 32 };
const U64: AbiType = { kind: 'integer', sign: 'unsigned', width: 64 };
const U128: AbiType = { kind: 'integer', sign: 'unsigned', width: 128 };

function addressType(path: string): AbiType {
  return { kind: 'struct', fields: [{ name: 'inner', type: FIELD }], path: `aztec::protocol_types::address::${path}` };
}

const RELAY_REQUEST: AbiType = {
  kind: 'struct',
  fields: [
    { name: 'app', type: addressType('aztec_address::AztecAddress') },
    { name: 'target', type: addressType('eth_address::EthAddress') },
    { name: 'selector', type: U32 },
    { name: 'args_hash', type: FIELD },
    { name: 'args_len', type: U32 },
    { name: 'has_precondition', type: { kind: 'boolean' } },
    { name: 'gas_limit', type: U64 },
    { name: 'max_aztec_per_gas', type: U128 },
    { name: 'max_priority_aztec_per_gas', type: U128 },
    { name: 'relay_tip', type: U128 },
    { name: 'deadline', type: U64 },
    { name: 'latency_tip', type: U128 },
    { name: 'latency_deadline', type: U64 },
    { name: 'salt', type: FIELD },
  ],
  path: 'relay::RelayRequest',
};

/** The event that the ledger emits for each relay request. */
export const RELAY_REQUESTED_EVENT: EventMetadataDefinition = {
  eventSelector: EventSelector.fromString('0x91e4eefe'),
  abiType: {
    kind: 'struct',
    fields: [{ name: 'request', type: RELAY_REQUEST }],
    path: 'RelayLedger::RelayRequested',
  },
  fieldNames: ['request'],
};
