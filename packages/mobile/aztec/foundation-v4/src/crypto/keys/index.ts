import { BarretenbergNative } from '@aztec/bb.js';
import { Fr } from '@aztec/foundation/curves/bn254';
import { Buffer } from 'buffer';

export async function vkAsFieldsMegaHonk(input: Buffer): Promise<Fr[]> {
  const api = await BarretenbergNative.initSingleton();
  const result = await api.acirVkAsFieldsMegaHonk(input);
  
  // Convert bb-rn.js Fr to foundation Fr
  return result.map(bbFr => Fr.fromBuffer(Buffer.from(bbFr.toBuffer())));
}
