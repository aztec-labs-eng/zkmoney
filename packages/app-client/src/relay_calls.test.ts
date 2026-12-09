import { AztecAddress, EthAddress } from '@aztec-labs/aztec.js/addresses';
import type { ContractFunctionInteraction } from '@aztec-labs/aztec.js/contracts';
import { Fr } from '@aztec-labs/aztec.js/fields';
import { sha256ToField } from '@aztec-labs/foundation/crypto/sha256';
import { TxHash } from '@aztec-labs/stdlib/tx';

import { type BroadcastL1Operation, L1OperationCondition } from '@obsidion/l1-contracts/l1_operation_calldata.js';

import { encodeFunctionData, erc20Abi } from 'viem';
import { describe, expect, it, type Mock, vi } from 'vitest';

import {
  MAX_RELAY_CALLDATA_BYTES,
  RELAY_ARGS_FIELDS,
  type RelayL1Operation,
  type RelayMethod,
  type RelayQuote,
  type RelaySponsor,
  relayL1Operation,
  relayL1OperationOf,
  relayRequestId,
  relayRequestMaxCost,
  relaySubscribeCall,
  toRelayL1Operation,
} from './relay_calls.js';

type Relay = RelaySponsor['methods'][RelayMethod];

const INTERACTION = {} as ContractFunctionInteraction;
const USER = AztecAddress.fromFieldUnsafe(new Fr(0x1234n));
const SPONSOR = AztecAddress.fromFieldUnsafe(new Fr(0x5678n));
const SELECTOR = Buffer.from('a9059cbb', 'hex');

/** A hand-written RelaySponsor slice with one mock per relay function. */
function fakeSponsor() {
  const relays = Object.fromEntries(
    RELAY_ARGS_FIELDS.map(size => [`relay_${size}_fields`, vi.fn<Relay>(() => INTERACTION)]),
  ) as Record<RelayMethod, Mock<Relay>>;
  const subscribe = vi.fn<RelaySponsor['methods']['subscribe']>(() => INTERACTION);
  const sponsor: RelaySponsor = { methods: { ...relays, subscribe } };
  return { sponsor, relays, subscribe };
}

function operation(argsLen: number): RelayL1Operation {
  const args = Buffer.from(Array.from({ length: argsLen }, (_, i) => (i % 251) + 1));
  return { target: EthAddress.fromString('0x00000000000000000000000000000000000000aa'), calldata: Buffer.concat([SELECTOR, args]) };
}

const QUOTE: RelayQuote = {
  gasLimit: 300_000n,
  maxAztecPerGas: 7n,
  relayTip: 11n,
  deadline: 1_800_000_000n,
  latencyTip: 0n,
  latencyDeadline: 0n,
  salt: new Fr(99n),
};

describe('relayL1Operation', () => {
  it('calls the smallest relay function that fits the arguments, at both edges of each size', () => {
    RELAY_ARGS_FIELDS.forEach((size, i) => {
      const smallest = i === 0 ? 0 : RELAY_ARGS_FIELDS[i - 1] * 31 + 1;
      for (const argsLen of [smallest, size * 31]) {
        const { sponsor, relays } = fakeSponsor();
        expect(relayL1Operation(sponsor, USER, operation(argsLen), QUOTE)).toBe(INTERACTION);
        const called = Object.entries(relays).filter(([, relay]) => relay.mock.calls.length > 0);
        expect(called.map(([method]) => method)).toEqual([`relay_${size}_fields`]);
        const [, params, fields] = relays[`relay_${size}_fields`].mock.calls[0];
        expect(fields).toHaveLength(size);
        expect(params.args_len).toBe(argsLen);
      }
    });
  });

  it('sends the user, the split calldata and the quote', () => {
    const { sponsor, relays } = fakeSponsor();
    const op = operation(40);
    const args = op.calldata.subarray(4);

    relayL1Operation(sponsor, USER, op, QUOTE);

    const [user, params, fields] = relays.relay_16_fields.mock.calls[0];
    expect(user).toBe(USER);
    expect(params).toEqual({
      target: op.target,
      selector: 0xa9059cbb,
      args_hash: sha256ToField([args]),
      args_len: 40,
      precondition_message: undefined,
      precondition_message_tx: undefined,
      gas_limit: 300_000n,
      max_aztec_per_gas: 7n,
      relay_tip: 11n,
      deadline: 1_800_000_000n,
      latency_tip: 0n,
      latency_deadline: 0n,
      salt: QUOTE.salt,
    });
    // Each field holds 31 bytes of the arguments, big-endian, and the last one is zero-padded.
    expect(fields[0]).toEqual(Fr.fromBuffer(Buffer.concat([Buffer.alloc(1), args.subarray(0, 31)])));
    expect(fields[1]).toEqual(Fr.fromBuffer(Buffer.concat([Buffer.alloc(1), args.subarray(31), Buffer.alloc(22)])));
    expect(fields.slice(2).every(field => field.isZero())).toBe(true);
  });

  it('names the precondition message and the tx that sent it', () => {
    const { sponsor, relays } = fakeSponsor();
    const message = new Fr(77n);
    const txHash = TxHash.fromBigInt(55n);

    relayL1Operation(sponsor, USER, { ...operation(32), precondition: { message, txHash } }, QUOTE);
    relayL1Operation(sponsor, USER, { ...operation(32), precondition: { message } }, QUOTE);

    const [[, sent], [, own]] = relays.relay_16_fields.mock.calls;
    expect([sent.precondition_message, sent.precondition_message_tx]).toEqual([message, txHash.hash]);
    expect([own.precondition_message, own.precondition_message_tx]).toEqual([message, undefined]);
  });

  it('rejects calldata that no relay function carries', () => {
    const { sponsor } = fakeSponsor();
    expect(() => relayL1Operation(sponsor, USER, operation(MAX_RELAY_CALLDATA_BYTES - 3), QUOTE)).toThrow(/max 63488/);
    expect(() =>
      relayL1Operation(sponsor, USER, { ...operation(0), calldata: Buffer.from('a905', 'hex') }, QUOTE),
    ).toThrow(/4-byte selector/);
  });
});

describe('relayL1OperationOf', () => {
  it('joins the selector and the arguments, and keeps the precondition', () => {
    const precondition = { message: new Fr(77n) };
    const call = { target: '0x00000000000000000000000000000000000000aa', selector: 0x00c0ffee, args: '0x0102' } as const;

    expect(relayL1OperationOf(call, precondition)).toEqual({
      target: EthAddress.fromString(call.target),
      calldata: Buffer.from('00c0ffee0102', 'hex'),
      precondition,
    });
    expect(relayL1OperationOf(call)).not.toHaveProperty('precondition');
  });
});

describe('relaySubscribeCall', () => {
  it('subscribes the user', () => {
    const { sponsor, subscribe } = fakeSponsor();
    expect(relaySubscribeCall(sponsor, USER)).toBe(INTERACTION);
    expect(subscribe.mock.calls).toEqual([[USER]]);
  });
});

describe('relayRequestId', () => {
  // The id that `RelayRequest::id` of the ledger and `RelayLib.requestId` of the vault compute: the SHA-256 of the
  // twelve request fields as 32-byte words, with its top byte dropped.
  it('hashes the request as the ledger does, with the sponsor as its app', () => {
    const op = operation(40);
    const word = (value: bigint | Fr) => (typeof value === 'bigint' ? new Fr(value) : value).toBuffer();
    const expected = sha256ToField([
      SPONSOR.toBuffer(),
      word(op.target.toField()),
      word(0xa9059cbbn),
      word(sha256ToField([op.calldata.subarray(4)])),
      word(0n),
      word(QUOTE.gasLimit),
      word(QUOTE.maxAztecPerGas),
      word(QUOTE.relayTip),
      word(QUOTE.deadline),
      word(QUOTE.latencyTip),
      word(QUOTE.latencyDeadline),
      word(QUOTE.salt),
    ]);

    expect(relayRequestId(SPONSOR, op, QUOTE)).toBe(expected.toString());
  });

  it('differs by salt, by app and by whether the request has a precondition', () => {
    const op = operation(40);
    const ids = [
      relayRequestId(SPONSOR, op, QUOTE),
      relayRequestId(SPONSOR, op, { ...QUOTE, salt: new Fr(100n) }),
      relayRequestId(USER, op, QUOTE),
      relayRequestId(SPONSOR, { ...op, precondition: { message: new Fr(1n) } }, QUOTE),
    ];
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('relayRequestMaxCost', () => {
  it('is the gas at its highest price plus both tips', () => {
    expect(relayRequestMaxCost({ ...QUOTE, latencyTip: 5n })).toBe(300_000n * 7n + 11n + 5n);
  });
});

describe('toRelayL1Operation', () => {
  const broadcast = (condition: L1OperationCondition): BroadcastL1Operation => ({
    target: EthAddress.fromString('0x00000000000000000000000000000000000000aa'),
    payoutToken: EthAddress.fromString('0x00000000000000000000000000000000000000bb'),
    calldata: Buffer.from(encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [`0x${'11'.repeat(20)}`, 1n] }).slice(2), 'hex'),
    condition,
  });

  it.each([
    ['an immediate', L1OperationCondition.immediate()],
    ['a balance', L1OperationCondition.balance(EthAddress.random(), EthAddress.random())],
  ])('keeps the target and the calldata of %s operation', (_, condition) => {
    const op = broadcast(condition);
    expect(toRelayL1Operation(op)).toEqual({ target: op.target, calldata: op.calldata });
  });

  it('refuses a withdrawal finalization', () => {
    expect(() => toRelayL1Operation(broadcast(L1OperationCondition.messageInOutbox()))).toThrow(/not relayed/);
  });
});
