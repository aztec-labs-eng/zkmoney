import type { S3Client } from '@aws-sdk/client-s3';
import type { Address, Hex } from 'viem';

import { type RowState, type S3Location, S3StateStore, type StateStore, parseRowState } from './s3_state_store.js';

const STATE_SCHEMA_VERSION = 1;

export interface TrackedOperationRow {
  label: string;
  kind: 'refund';
  target: Address;
  calldata: Hex;
  nullifiers: Hex[];
  simulation?: string;
  l2TxHash: string;
  broadcastAt: number;
  firstSeen: number;
  failingSince?: number;
}

export type TrackedOperationState = RowState<TrackedOperationRow, typeof STATE_SCHEMA_VERSION>;

export type TrackedOperationStore = StateStore<TrackedOperationState>;

export function emptyTrackedOperationState(): TrackedOperationState {
  return { schemaVersion: STATE_SCHEMA_VERSION, cursorByBroadcaster: {}, processedTxs: {}, rows: [] };
}

/** Reads the state of any build, and drops the rows of an operation kind that the check does not track. */
export function parseTrackedOperationState(raw: string, where: string): TrackedOperationState {
  const state = parseRowState<TrackedOperationRow, typeof STATE_SCHEMA_VERSION>(
    raw,
    { schemaVersion: STATE_SCHEMA_VERSION, what: 'tracked L1 operation' },
    where,
  );
  return { ...state, rows: state.rows.filter(row => row.kind === 'refund') };
}

export class S3TrackedOperationStore extends S3StateStore<TrackedOperationState> {
  constructor(location: S3Location, s3: Pick<S3Client, 'send'>) {
    super(location, s3, { empty: emptyTrackedOperationState, parse: parseTrackedOperationState });
  }
}
