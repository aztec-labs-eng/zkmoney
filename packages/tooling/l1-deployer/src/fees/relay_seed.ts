import { AztecAddress } from '@aztec-labs/aztec.js/addresses';

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  address,
  bytes32,
  contractPins,
  environmentsDirectory,
  parseJson,
  record,
  requireValue,
  stringField,
} from '../lib/commands.js';
import { environmentName } from '../lib/environment.js';
import { sha256 } from '../lib/s3_catalog_store.js';
import { seedName } from '../lib/seed_name.js';
import { parseUnitId } from '../lib/unit_id.js';

type PinnedContract = { address: string; codeHash: string };

// aztec-relay's deployment on the rollup of the fees: the RelayVault, which holds the relay balance of every app, the
// RelayExecutor, which runs the relayed calls, the OxideWithdrawer, which a relayed withdrawal targets, and the L2
// address of the RelayLedger. The aztec-relay team deploys them. zk.money's root verifies them and deploys none.
export type RelaySeed = {
  vault: PinnedContract;
  executor: PinnedContract;
  oxideWithdrawer: PinnedContract;
  ledger: string;
};

const contracts = ['vault', 'executor', 'oxideWithdrawer'] as const;
const fields = [...contracts, 'ledger'];

export function parseRelaySeed(value: unknown): RelaySeed {
  const seed = record(value, 'relay seed');
  requireValue(
    Object.keys(seed).sort().join() === [...fields].sort().join(),
    `relay seed must contain exactly ${fields.join(', ')}`,
  );
  const pinned = (name: (typeof contracts)[number]): PinnedContract => {
    const contract = record(seed[name], `relay ${name}`);
    requireValue(
      Object.keys(contract).sort().join() === 'address,codeHash',
      `relay ${name} must contain exactly address, codeHash`,
    );
    const at = stringField(contract.address, `relay ${name} address`, address).toLowerCase();
    requireValue(BigInt(at) !== 0n, `relay ${name} address must be nonzero`);
    return { address: at, codeHash: stringField(contract.codeHash, `relay ${name} codeHash`, bytes32).toLowerCase() };
  };
  const parsed = {
    vault: pinned('vault'),
    executor: pinned('executor'),
    oxideWithdrawer: pinned('oxideWithdrawer'),
    ledger: stringField(seed.ledger, 'relay ledger', bytes32).toLowerCase(),
  };
  requireValue(
    new Set(contracts.map(name => parsed[name].address)).size === contracts.length,
    'relay vault, executor and oxideWithdrawer must be three contracts',
  );
  requireValue(BigInt(parsed.ledger) !== 0n, 'relay ledger must be nonzero');
  return parsed;
}

// The checked-in relay seed of fees `feesId` in `environment`, beside the fees seed of the same name.
export function relaySeedFile(environment: string, feesId: string): string {
  stringField(environment, 'environment', environmentName);
  return path.join(
    environmentsDirectory(),
    'deployments/seeds',
    environment,
    'relays',
    `${seedName(environment, parseUnitId('fees', feesId))}.json`,
  );
}

// Fees fund the relay balance of their ClaimFPC, so every fees ID needs a relay seed.
export function readRelaySeed(environment: string, feesId: string): { seed: RelaySeed; sha256: string } {
  const file = relaySeedFile(environment, feesId);
  requireValue(existsSync(file), `missing checked-in relay seed: ${file}`);
  const bytes = readFileSync(file);
  return { seed: parseRelaySeed(parseJson(bytes, 'relay seed')), sha256: sha256(bytes) };
}

// The class ID of the RelayLedger artifact that @obsidion/contracts pins, which the wallet registers the ledger with.
export function pinnedRelayLedgerClassId(): string {
  const pins = record(parseJson(readFileSync(contractPins), 'contract pins'), 'contract pins');
  const artifacts = record(record(pins.relay_ledger_contract, 'RelayLedger pin').artifacts, 'RelayLedger artifacts');
  const artifact = record(artifacts['relay_ledger_contract-RelayLedger.json'], 'RelayLedger artifact');
  return stringField(artifact.classId, 'RelayLedger class ID', bytes32).toLowerCase();
}

// What the ledger check reads from an Aztec node.
export type RelayLedgerNode = {
  getContract(
    address: AztecAddress,
    referenceBlock: 'checkpointed',
  ): Promise<{ currentContractClassId: { toString(): string }; immutablesHash: { toString(): string } } | undefined>;
};

// Fails unless the seed's ledger is live on the L2 with the pinned class and pays the seed's vault. A ledger keeps its
// vault's L1 address as its immutables hash.
export async function requireRelayLedger(node: RelayLedgerNode, relay: RelaySeed, classId: string): Promise<void> {
  const instance = await node.getContract(AztecAddress.fromStringUnsafe(relay.ledger), 'checkpointed');
  requireValue(instance, `RelayLedger ${relay.ledger} is not visible at the checkpointed tip`);
  const live = instance.currentContractClassId.toString();
  requireValue(
    live.toLowerCase() === classId.toLowerCase(),
    `RelayLedger ${relay.ledger} has the class ${live}, not the pinned ${classId}`,
  );
  requireValue(
    BigInt(instance.immutablesHash.toString()) === BigInt(relay.vault.address),
    `RelayLedger ${relay.ledger} belongs to another vault than ${relay.vault.address}`,
  );
}
