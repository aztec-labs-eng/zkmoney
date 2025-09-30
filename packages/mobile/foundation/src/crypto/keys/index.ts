import { BarretenbergSyncTest } from 'bb-rn.js';
import { Fr } from '../../fields/fields.js';
import { Buffer } from 'buffer';

export async function vkAsFieldsMegaHonk(input: Buffer): Promise<Fr[]> {
  const api = await BarretenbergSyncTest.initSingleton();
  const result = await api.acirVkAsFieldsMegaHonk(input);
  
  // Convert bb-rn.js Fr to foundation Fr
  return result.map(bbFr => Fr.fromBuffer(Buffer.from(bbFr.toBuffer())));
}
