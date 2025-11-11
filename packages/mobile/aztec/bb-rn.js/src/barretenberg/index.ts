import { BarretenbergApiNative } from '../barretenberg_api/index.js';
import { createDebugLogger } from '../log/index.js';

let barretenbergNativeSingletonPromise: Promise<BarretenbergNative>;
let barretenbergNativeSingleton: BarretenbergNative;

export class BarretenbergNative extends BarretenbergApiNative {
  private constructor() {
    super();
  }

  private static async new(logger: (msg: string) => void = createDebugLogger('bb_native_sync')) {
    logger('Initializing Barretenberg sync with JSI bridge');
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
