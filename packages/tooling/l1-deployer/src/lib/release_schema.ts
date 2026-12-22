import { type Hex, keccak256 } from 'viem';

import { hex96, record, requireValue, stringField } from './commands.js';

export type Measurements = { PCR0: string; PCR1: string; PCR2: string };

export const bucketPattern = /^[a-z0-9][a-z0-9.-]+$/;

const debugPcr0Hash = '0xc980e59163ce244bb4bb6211f48c7b46f88a4f40943e84eb99bdc41e129bd293';

export function parseMeasurements(value: unknown): Measurements {
  const m = record(value, 'measurements');
  return {
    PCR0: stringField(m.PCR0, 'PCR0', hex96),
    PCR1: stringField(m.PCR1, 'PCR1', hex96),
    PCR2: stringField(m.PCR2, 'PCR2', hex96),
  };
}

export function pcr0Hash(pcr0: string): Hex {
  const hash = keccak256(`0x${stringField(pcr0, 'PCR0', hex96).toLowerCase()}`);
  requireValue(hash !== debugPcr0Hash, 'Nitro debug-mode PCR0 is refused: an enclave in debug mode reports all zeros');
  return hash;
}
