import { Fr } from '../../fields/fields.js';
import { Buffer } from 'buffer';
import { getBBClient } from '../bb-client.js';

export async function vkAsFieldsMegaHonk(input: Buffer): Promise<Fr[]> {
  const bbClient = getBBClient();
  const results = await bbClient.acirVkAsFieldsMegaHonk(input);

  return results.map((result: Buffer) => Fr.fromBuffer(result));
}
