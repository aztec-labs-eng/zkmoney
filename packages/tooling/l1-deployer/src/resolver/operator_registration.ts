import { requireValue } from '../lib/commands.js';
import type { OperatorEntry } from './operator.js';

export function planOperatorRegistration(
  live: OperatorEntry | undefined,
  target: OperatorEntry,
  mode: 'playground' | 'permanent',
): 'create' | 'unchanged' | 'replace' {
  if (!live) return 'create';
  if (
    live.publicKey.x === target.publicKey.x &&
    live.publicKey.y === target.publicKey.y &&
    live.l2Address.toLowerCase() === target.l2Address.toLowerCase() &&
    live.url === target.url &&
    live.forwardingTable.toLowerCase() === target.forwardingTable.toLowerCase()
  )
    return 'unchanged';
  requireValue(
    mode === 'permanent',
    'playground operator is already registered with different values; migration is separate',
  );
  return 'replace';
}
