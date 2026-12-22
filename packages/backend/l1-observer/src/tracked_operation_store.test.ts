import { describe, expect, it } from 'vitest';
import type { Address } from 'viem';

import {
  S3TrackedOperationStore,
  type TrackedOperationState,
  emptyTrackedOperationState,
  parseTrackedOperationState,
} from './tracked_operation_store.js';

const LOCATION = { bucket: 'oxide-l1-observer-state-dev', key: 'l1-observer/tracked-operations.json' };

describe('S3TrackedOperationStore', () => {
  it('starts from an empty state when the object is missing', async () => {
    const store = new S3TrackedOperationStore(LOCATION, fakeS3());

    await expect(store.load()).resolves.toEqual(emptyTrackedOperationState());
  });

  it('round-trips the state through the object', async () => {
    const s3 = fakeS3();
    const store = new S3TrackedOperationStore(LOCATION, s3);
    const state: TrackedOperationState = {
      schemaVersion: 1,
      cursorByBroadcaster: { '0xabc': 12 },
      processedTxs: { '0x01': 13 },
      rows: [
        {
          label: 'v1',
          kind: 'refund',
          target: '0x3' as Address,
          calldata: '0x04',
          nullifiers: ['0x05'],
          l2TxHash: '0x01',
          broadcastAt: 4,
          firstSeen: 5,
          failingSince: 6,
        },
      ],
    };

    await store.save(state);

    expect(s3.writes).toEqual([{ Bucket: LOCATION.bucket, Key: LOCATION.key, ContentType: 'application/json' }]);
    await expect(store.load()).resolves.toEqual(state);
  });

  it('drops the rows of an operation kind that the check does not track, and keeps the refunds', () => {
    const refund = {
      label: 'v1',
      kind: 'refund',
      target: '0x3',
      calldata: '0x04',
      recipient: '0x3',
      token: '0x2',
      threshold: '0',
      nullifiers: ['0x05'],
      l2TxHash: '0x01',
      broadcastAt: 4,
      firstSeen: 5,
    };
    const escrow = { ...refund, nullifiers: undefined, threshold: '7' };
    const state = {
      ...emptyTrackedOperationState(),
      cursorByBroadcaster: { '0xabc': 12 },
      rows: [{ ...escrow, kind: 'swap' }, refund, { ...escrow, kind: 'bridge' }],
    };

    expect(parseTrackedOperationState(JSON.stringify(state), 'test')).toEqual({ ...state, rows: [refund] });
  });

  it('rejects a state of another schema version', () => {
    const raw = JSON.stringify({ ...emptyTrackedOperationState(), schemaVersion: 2 });

    expect(() => parseTrackedOperationState(raw, 'test')).toThrow('test is not a version 1 tracked L1 operation state');
  });
});

function fakeS3() {
  let body: string | undefined;
  const writes: { Bucket?: string; Key?: string; ContentType?: string }[] = [];
  return {
    writes,
    send: (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      if (command.constructor.name === 'PutObjectCommand') {
        const { Bucket, Key, ContentType, Body } = command.input as Record<string, string>;
        writes.push({ Bucket, Key, ContentType });
        body = Body;
        return Promise.resolve({});
      }
      if (body === undefined) {
        return Promise.reject(Object.assign(new Error('missing'), { name: 'NoSuchKey' }));
      }
      const value = body;
      return Promise.resolve({ Body: { transformToString: () => Promise.resolve(value) } });
    },
  };
}
