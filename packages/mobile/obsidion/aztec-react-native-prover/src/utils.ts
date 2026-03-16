import { Fr } from '@aztec/foundation/curves/bn254';
import type { PrivateExecutionStep } from '@aztec/stdlib/kernel';
import { Encoder } from 'msgpackr';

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
  const rawSteps: RawExecutionStep[] = steps.map((step) => {
    const hasBinary = !!(step.witness as any).__witnessBinary;
    return {
      functionName: step.functionName,
      bytecodeGzipped: step.bytecode,
      witnessMapBinary: hasBinary
        ? (step.witness as any).__witnessBinary as Uint8Array
        : witnessMapToBytes(step.witness),
      vk: step.vk,
    };
  });

  const packed = new Encoder({ useRecords: false }).pack(rawSteps);
  // msgpackr reuses a global target buffer — the returned Uint8Array can have
  // a non-zero byteOffset into a large shared ArrayBuffer.  Copy into a
  // dedicated buffer so downstream consumers (Nitro/Rust) see offset 0.
  const result = new Uint8Array(packed.byteLength);
  result.set(packed);
  return result;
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

