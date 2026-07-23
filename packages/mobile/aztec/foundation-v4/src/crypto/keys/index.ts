import { BarretenbergNative } from '@aztec/bb.js';
import { Fr } from '@aztec/foundation/curves/bn254';
import { Buffer } from 'buffer';

// Known MegaHonk VK byte sizes per bb generation. This path hashes through the AMBIENT
// bb handle (no explicit generation binding, unlike the honk prover), so a wrong-generation
// artifact reaching it dies inside native bb with a cryptic size error. Detect the known
// cross-wire here and name it; unknown sizes still fall through to the native check.
const MEGA_VK_BYTES: Record<string, number> = { BBRNV4: 4064, BBRNV5: 4576 };

export async function vkAsFieldsMegaHonk(input: Buffer): Promise<Fr[]> {
  const api = await BarretenbergNative.initSingleton();
  const bound = api.hybridObjectName;
  const expected = MEGA_VK_BYTES[bound];
  if (expected !== undefined && input.length !== expected) {
    const other = Object.keys(MEGA_VK_BYTES).find(name => MEGA_VK_BYTES[name] === input.length);
    if (other) {
      throw new Error(
        `vkAsFieldsMegaHonk: generation cross-wire — a ${other}-generation VK (${input.length} bytes) ` +
          `reached the ${bound} runtime (expects ${expected}). A wrong-generation contract artifact was ` +
          `registered, or the ambient bb handle is stale for this call.`,
      );
    }
  }
  const result = await api.acirVkAsFieldsMegaHonk(input);

  // Convert bb-rn.js Fr to foundation Fr
  return result.map(bbFr => Fr.fromBuffer(Buffer.from(bbFr.toBuffer())));
}
