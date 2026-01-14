import { Fr } from '@aztec/foundation/curves/bn254';
import type { PrivateExecutionStep } from '@aztec/stdlib/kernel';
import { pack, Decoder } from 'msgpackr';

export type RawExecutionStep = {
  functionName: string;
  bytecodeGzipped: Uint8Array;
  witnessMapBinary: Uint8Array;
  vk: Uint8Array;
};

export function witnessMapToBytes(witness: Map<number, string | Fr>): Uint8Array {
  const entries = Array.from(witness.entries());
  const buffer = new Uint8Array(entries.length * 36);
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);

  let offset = 0;
  for (const [index, value] of entries) {
    view.setUint32(offset, index, false);
    offset += 4;

    let fieldBytes: Uint8Array;
    if (typeof value === 'string') {
      const hex = value.startsWith('0x') ? value.slice(2) : value;
      const padded = hex.padStart(64, '0');
      fieldBytes = new Uint8Array(32);
      for (let i = 0; i < 32; i++) {
        fieldBytes[i] = parseInt(padded.substr(i * 2, 2), 16);
      }
    } else {
      fieldBytes = new Uint8Array(value.toBuffer());
    }

    buffer.set(fieldBytes, offset);
    offset += 32;
  }

  return buffer;
}

export function prepareStepsForNative(steps: PrivateExecutionStep[]): Uint8Array {
  const rawSteps: RawExecutionStep[] = steps.map(step => ({
    functionName: step.functionName,
    bytecodeGzipped: step.bytecode,
    witnessMapBinary: witnessMapToBytes(step.witness),
    vk: step.vk,
  }));
  return pack(rawSteps);
}

export function parseBigEndianU32Array(buffer: Uint8Array): number[] {
  const dv = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const count = buffer.byteLength >>> 2;
  const out = new Array<number>(count);
  for (let i = 0, off = 0; i < count; i++, off += 4) out[i] = dv.getUint32(off, false);
  return out;
}

/**
 * Foreign call handler for protocol circuits.
 */
export const foreignCallHandler = async (name: string, _inputs: string[][]): Promise<string[][]> => {
  switch (name) {
    case 'noOp':
      return [];
    default:
      throw new Error(`Unknown foreign call in protocol circuit: ${name}`);
  }
};

/**
 * Parse Chonk proof from msgpack-encoded native response.
 * Native RN bindings use snake_case (mega_proof, goblin_proof, etc.)
 * Note: This differs from WASM bb.js which uses camelCase
 * (Previously called parseClientIvcProof - renamed with ClientIvc → Chonk)
 */
export function parseChonkProof(proofMsgpack: Uint8Array): Fr[] {
  const decoder = new Decoder({ useRecords: false });
  const data = decoder.decode(Buffer.from(proofMsgpack));

  const megaProof = data.mega_proof;
  const goblinProof = data.goblin_proof;

  if (!megaProof || !goblinProof) {
    console.error('[parseChonkProof] Keys found:', Object.keys(data));
    throw new Error('Invalid proof structure: missing mega_proof or goblin_proof');
  }

  const eccvmProof = goblinProof.eccvm_proof;

  // Flatten all proof components
  const allFields: Uint8Array[] = [
    ...megaProof,
    ...goblinProof.merge_proof,
    ...eccvmProof.pre_ipa_proof,
    ...eccvmProof.ipa_proof,
    ...goblinProof.translator_proof,
  ];

  // Convert Uint8Array fields to Fr (each field is 32 bytes)
  return allFields.map((field, i) => {
    if (!(field instanceof Uint8Array) || field.length !== 32) {
      throw new Error(`Field ${i}: expected 32-byte Uint8Array, got ${typeof field}`);
    }
    return Fr.fromBuffer(Buffer.from(field));
  });
}
