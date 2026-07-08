import { BarretenbergApiNative } from '../barretenberg_api/index.js';
import type { ChonkProofFields } from '../proof/index.js';
import { createDebugLogger } from '../log/index.js';

let barretenbergNativeSingletonPromise: Promise<BarretenbergNative>;
let barretenbergNativeSingleton: BarretenbergNative;

export class BarretenbergNative extends BarretenbergApiNative {
  private constructor() {
    super();
  }

  private static async new(logger: (msg: string) => void = createDebugLogger('bb_native_sync')) {
    logger('Initializing Barretenberg with JSI bridge');
    return new BarretenbergNative();
  }

  static async initSingleton(logger: (msg: string) => void = createDebugLogger('bb_native_sync')) {
    if (!barretenbergNativeSingletonPromise) {
      // console.log("BarretenbergNative.new(...) called")
      barretenbergNativeSingletonPromise = BarretenbergNative.new(logger);
    }

    barretenbergNativeSingleton = await barretenbergNativeSingletonPromise;
    // console.log("BarretenbergNative.initSingleton(...) returned")
    return barretenbergNativeSingleton;
  }
}

// ponytail: BarretenbergSync shim — the mobile build has no sync WASM Barretenberg.
// The only mobile-resolved caller is stdlib ChonkProof.fromCompressedBytes, a path
// unreachable here: the native prover emits UNCOMPRESSED proofs (raw field arrays)
// and nothing on-device deserializes a compressed ChonkProof. This exists so that
// import resolves and the dead path fails loudly instead of throwing on `undefined`.
// Upgrade path if a compressed proof ever must be decompressed on-device: add a
// synchronous native chonkDecompressProof binding (Rust-v5 crate + BBRN nitro spec)
// and route this through it.
export class BarretenbergSync {
  private static readonly singleton = new BarretenbergSync();

  static getSingleton(): BarretenbergSync {
    return BarretenbergSync.singleton;
  }

  chonkDecompressProof(_input: { compressedProof: Uint8Array }): { proof: ChonkProofFields } {
    throw new Error(
      'chonkDecompressProof is unavailable on the mobile build: compressed ChonkProof decompression ' +
        'needs sync WASM Barretenberg. Mobile proofs are produced uncompressed; add a native ' +
        'chonkDecompressProof binding if a compressed proof must be deserialized on-device.',
    );
  }
}
