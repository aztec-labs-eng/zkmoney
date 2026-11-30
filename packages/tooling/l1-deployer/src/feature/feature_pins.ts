import { spawn } from 'node:child_process';
import net from 'node:net';
import { type Hex, getContractAddress, keccak256 } from 'viem';

import { address, requireValue, run, stringField } from '../lib/commands.js';
import { pinVariable } from './feature_seed.js';

// The runtime pins of one contract that the feature project deploys with `creation_proof_mode = "pinned_runtime"`:
// its address and runtime hash, and the address and runtime hash of each contract that its constructor creates.
export type FeaturePin = {
  address: string;
  salt: string;
  initcodeHash: string;
  codeHash: string;
  created: { getter: string; createNonce: number; address: string; codeHash: string }[];
};
export type FeaturePins = Record<string, FeaturePin>;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as net.AddressInfo).port;
      server.close(() => resolve(port));
    });
  });
}

const same = (a: unknown, b: unknown) => String(a).toLowerCase() === String(b).toLowerCase();

// Fresh root bindings use a temporary fork. No transaction is sent to forkUrl.
export async function withPinFork<T>(forkUrl: string | undefined, measure: (rpc: string) => Promise<T>): Promise<T> {
  const port = await freePort();
  const rpc = `http://127.0.0.1:${port}`;
  const anvil = spawn('anvil', ['--port', String(port), '--silent', ...(forkUrl ? ['--fork-url', forkUrl] : [])], {
    stdio: 'ignore',
  });
  let startError: Error | undefined;
  anvil.once('error', error => {
    startError = error;
  });
  try {
    let ready = false;
    for (let attempt = 0; attempt < 300 && !ready; attempt++) {
      if (startError) throw startError;
      ready = run('cast', ['chain-id', '--rpc-url', rpc], { allowFailure: true }).status === 0;
      if (!ready) await new Promise(resolve => setTimeout(resolve, 100));
    }
    requireValue(ready, 'local Anvil chain did not start');
    return await measure(rpc);
  } finally {
    anvil.kill();
  }
}

// Read the existing FeaturePins format from an actual local deployment, including each constructor-created child.
// A code hash is the hash of the code that eth_getCode returns. Once a fork mines a block, Anvil's eth_getProof gives the
// empty-code hash for an account that the fork has not written, so `cast codehash` would pin a live contract to it.
export function readFeaturePin(
  rpc: string,
  parent: Pick<FeaturePin, 'address' | 'salt' | 'initcodeHash'>,
  created: { getter: string; createNonce: number }[],
): FeaturePin {
  const cast = (args: string[]) => run('cast', [...args, '--rpc-url', rpc]).stdout.trim();
  const codeHash = (at: string) => {
    const code = cast(['code', at]) as Hex;
    requireValue(code !== '0x', `pin target ${at} has no code`);
    return keccak256(code);
  };
  return {
    ...parent,
    codeHash: codeHash(parent.address),
    created: created.map(({ getter, createNonce }) => {
      const child = stringField(cast(['call', parent.address, `${getter}()(address)`]), getter, address);
      requireValue(
        same(child, getContractAddress({ from: parent.address as `0x${string}`, nonce: BigInt(createNonce) })),
        `${parent.address}.${getter}() is not the contract its constructor created with nonce ${createNonce}`,
      );
      return { getter, createNonce, address: child.toLowerCase(), codeHash: codeHash(child) };
    }),
  };
}

// The Etherplan variables that carry the pins into the feature project.
export function pinVariables(pins: FeaturePins): Record<string, string> {
  return Object.fromEntries(
    Object.entries(pins).flatMap(([id, pin]) => [
      [pinVariable(id), pin.codeHash],
      ...pin.created.map(child => [pinVariable(id, child.getter), child.codeHash]),
    ]),
  );
}
