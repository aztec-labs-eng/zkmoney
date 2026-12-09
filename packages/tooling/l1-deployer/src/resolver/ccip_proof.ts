import {
  type Address,
  type Hex,
  type PublicClient,
  decodeAbiParameters,
  decodeErrorResult,
  encodeAbiParameters,
  encodeFunctionData,
  parseAbi,
  parseAbiParameters,
  toFunctionSelector,
  toHex,
} from 'viem';
import { namehash, packetToBytes } from 'viem/ens';
import { setTimeout } from 'node:timers/promises';

import { address, record, requireValue, stringField } from '../lib/commands.js';

const abi = parseAbi([
  'error OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callbackFunction, bytes extraData)',
  'function addr(bytes32 node) view returns (address)',
  'function resolve(bytes name, bytes data) view returns (bytes)',
  'function resolveWithProof(bytes response, bytes extraData) view returns (bytes)',
]);
const addressResult = parseAbiParameters('address');
const proofResult = parseAbiParameters('bytes,bytes32[],address');

type ProbeOptions = { gatewayTemplate?: string; fetcher?: typeof fetch; retryMs?: number };

export async function readCcipProof(
  client: Pick<PublicClient, 'request' | 'readContract'>,
  resolver: Address,
  name: string,
  options: ProbeOptions = {},
) {
  const inner = encodeFunctionData({ abi, functionName: 'addr', args: [namehash(name)] });
  const data = encodeFunctionData({
    abi,
    functionName: 'resolve',
    args: [toHex(packetToBytes(name)), inner],
  });
  const deadline = Date.now() + (options.retryMs ?? 0);
  let revert: Hex | undefined;
  while (!revert) {
    try {
      await client.request({ method: 'eth_call', params: [{ to: resolver, data }, 'latest'] });
      break;
    } catch (error) {
      for (let cause: unknown = error; cause && !revert; cause = (cause as { cause?: unknown }).cause) {
        const data = (cause as { data?: unknown }).data;
        if (typeof data === 'string' && data.startsWith('0x556f1830')) revert = data as Hex;
      }
      if (!revert) {
        if (!options.retryMs || Date.now() >= deadline) throw error;
        await setTimeout(4_000);
      }
    }
  }
  requireValue(revert, 'resolve did not request an OffchainLookup');
  const decoded = decodeErrorResult({ abi, data: revert });
  const [sender, urls, callData, callback, extraData] = decoded.args;
  requireValue(
    sender.toLowerCase() === resolver.toLowerCase(),
    'the Resolver requested an unexpected OffchainLookup',
  );
  const template = stringField(urls[0], 'CCIP URL template');
  if (options.gatewayTemplate) {
    requireValue(
      urls.length === 1 &&
        template === options.gatewayTemplate &&
        callback === toFunctionSelector('resolveWithProof(bytes,bytes)'),
      'CCIP lookup did not select this gateway and callback',
    );
  }
  const url = template.replace('{sender}', sender.toLowerCase()).replace('{data}', callData.toLowerCase());
  const fetcher = options.fetcher ?? fetch;
  const response = await fetcher(url, {
    signal: AbortSignal.timeout(30_000),
    ...(options.gatewayTemplate ? { redirect: 'error' } : {}),
  });
  requireValue(response.ok, `gateway returned HTTP ${response.status}`);
  const proof = stringField(
    record(await response.json(), 'gateway response').data,
    'gateway proof',
    /^0x[a-fA-F0-9]+$/,
  ) as Hex;
  const expectedResult = await client.readContract({
    address: resolver,
    abi,
    functionName: 'resolveWithProof',
    args: [proof, extraData],
  });
  const [sipa] = decodeAbiParameters(addressResult, expectedResult);
  if (options.gatewayTemplate) {
    const [, , proofSipa] = decodeAbiParameters(proofResult, proof);
    requireValue(
      address.test(sipa) &&
        BigInt(sipa) !== 0n &&
        expectedResult.toLowerCase() === encodeAbiParameters(addressResult, [proofSipa]),
      'on-chain Resolver result does not match the gateway proof SIPA',
    );
  }
  return { url, extraData, response: proof, expectedResult, sipa };
}
