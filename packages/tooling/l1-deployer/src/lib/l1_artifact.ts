import { readFileSync } from 'node:fs';
import path from 'node:path';
import { type Abi, type Hex, encodeDeployData, getContractAddress, keccak256, stringToHex } from 'viem';

import { l1Artifacts, parseJson, record, requireValue, stringField } from './commands.js';

// Etherplan's bundled atomic CREATE2 factory, which every Anvil chain predeploys. Etherplan deploys every contract with
// a salt through it.
export const create2Factory = '0x4e59b44847b379578588920cA78FbF26c0B4956C';

/** The ABI and creation bytecode of a contract of this build, such as `ForwardingTable.sol/ForwardingTable.json`. */
export function readArtifact(file: string): { abi: Abi; bytecode: Hex } {
  const compiled = record(parseJson(readFileSync(path.join(l1Artifacts, file)), file), file);
  requireValue(Array.isArray(compiled.abi), `${file} has no ABI`);
  const { object } = record(compiled.bytecode, `${file} bytecode`);
  return {
    abi: compiled.abi as Abi,
    bytecode: stringField(object, `${file} initcode`, /^0x([0-9a-fA-F]{2})+$/) as Hex,
  };
}

export function initcode(file: string, args: unknown[] = []): Hex {
  return encodeDeployData({ ...readArtifact(file), args } as never);
}

/** The CREATE2 salt that Etherplan derives from `mixer`. */
export const create2Salt = (mixer: string): Hex => keccak256(stringToHex(mixer));

/** The address at which Etherplan deploys `code` under `mixer`. */
export function create2Address(mixer: string, code: Hex): string {
  return getContractAddress({ opcode: 'CREATE2', from: create2Factory, salt: create2Salt(mixer), bytecode: code });
}
