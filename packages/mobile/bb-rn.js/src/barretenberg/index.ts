import { BarretenbergApiSync, BarretenbergApiSyncTest } from "../barretenberg_api/index.js"
// import { Crs, GrumpkinCrs } from "../crs/index.js"
// import { RawBuffer } from "../types/raw_buffer.js"
import { createDebugLogger } from "../log/index.js"

// export { BarretenbergVerifier } from "./verifier.js"
// export { UltraHonkBackend, AztecClientBackend } from "./backend.js"

// export type BackendOptions = {
//   /** @description Number of threads to run the backend worker on */
//   threads?: number

//   /** @description Initial and Maximum memory to be alloted to the backend worker */
//   memory?: { initial?: number; maximum?: number }

//   /** @description Path to download CRS files */
//   crsPath?: string

//   /** @description Logging function */
//   logger?: (msg: string) => void
// }

// export type CircuitOptions = {
//   /** @description Whether to produce SNARK friendly proofs */
//   recursive: boolean
// }

/**
 * React Native native bridge interface for Barretenberg
 * This will be implemented through Swift/Kotlin native modules
 */
interface BarretenbergNativeModule {
  callNativeFunction(functionName: string, args: any[]): Promise<any>
  callNativeFunctionSync(functionName: string, args: any[]): any
}

// Placeholder for React Native native module
// In a real implementation, this would import from react-native
let nativeModule: BarretenbergNativeModule | null = null

// try {
//   // This would be replaced with actual React Native native module import
//   // import { NativeModules } from 'react-native';
//   // nativeModule = NativeModules.BarretenbergModule;
// } catch (error) {
//   console.warn("React Native native module not available, using stub implementation")
// }

// /**
//  * The main class library consumers interact with.
//  * It extends the generated api, and provides a static constructor "new" to compose components.
//  */
// export class Barretenberg extends BarretenbergApi {
//   private options: BackendOptions

//   private constructor(options: BackendOptions) {
//     super()
//     this.options = options
//   }

//   /**
//    * Constructs an instance of Barretenberg.
//    * Uses React Native native bridge instead of WASM.
//    */
//   static async new(options: BackendOptions = {}) {
//     if (!nativeModule) {
//       throw new Error(
//         "Barretenberg native module not available. Make sure bb-swift is properly linked.",
//       )
//     }

//     const logger = options.logger ?? createDebugLogger("bb_native")
//     logger("Initializing Barretenberg with native bridge")

//     return new Barretenberg(options)
//   }

//   async getNumThreads() {
//     return this.options.threads ?? 1
//   }

//   async initSRSForCircuitSize(circuitSize: number): Promise<void> {
//     const crs = await Crs.new(circuitSize + 1, this.options.crsPath, this.options.logger)
//     await this.srsInitSrs(
//       new RawBuffer(crs.getG1Data()),
//       crs.numPoints,
//       new RawBuffer(crs.getG2Data()),
//     )
//   }

//   async initSRSClientIVC(srsSize = this.getDefaultSrsSize()): Promise<void> {
//     const crs = await Crs.new(srsSize + 1, this.options.crsPath, this.options.logger)
//     const grumpkinCrs = await GrumpkinCrs.new(
//       2 ** 16 + 1,
//       this.options.crsPath,
//       this.options.logger,
//     )

//     await this.srsInitSrs(
//       new RawBuffer(crs.getG1Data()),
//       crs.numPoints,
//       new RawBuffer(crs.getG2Data()),
//     )
//     await this.srsInitGrumpkinSrs(new RawBuffer(grumpkinCrs.getG1Data()), grumpkinCrs.numPoints)
//   }

//   getDefaultSrsSize(): number {
//     // iOS browser is very aggressive with memory. Check if running in browser and on iOS
//     // We expect the mobile iOS browser to kill us >=1GB, so no real use in using a larger SRS.
//     if (typeof window !== "undefined" && /iPad|iPhone/.test(navigator.userAgent)) {
//       return 2 ** 18
//     }
//     return 2 ** 20
//   }

//   async acirInitSRS(
//     bytecode: Uint8Array,
//     recursive: boolean,
//     honkRecursion: boolean,
//   ): Promise<void> {
//     const [_total, subgroupSize] = await this.acirGetCircuitSizes(
//       bytecode,
//       recursive,
//       honkRecursion,
//     )
//     return this.initSRSForCircuitSize(subgroupSize)
//   }

//   async destroy() {
//     // Cleanup native resources if needed
//   }
// }

let barretenbergSyncSingletonPromise: Promise<BarretenbergSync>
let barretenbergSyncSingleton: BarretenbergSync

export class BarretenbergSync extends BarretenbergApiSync {
  private constructor() {
    super()
  }

  private static async new(logger: (msg: string) => void = createDebugLogger("bb_native_sync")) {
    if (!nativeModule) {
      throw new Error(
        "Barretenberg native module not available. Make sure bb-swift is properly linked.",
      )
    }

    logger("Initializing Barretenberg sync with native bridge")
    return new BarretenbergSync()
  }

  static async initSingleton(logger: (msg: string) => void = createDebugLogger("bb_native_sync")) {
    if (!barretenbergSyncSingletonPromise) {
      barretenbergSyncSingletonPromise = BarretenbergSync.new(logger)
    }

    barretenbergSyncSingleton = await barretenbergSyncSingletonPromise
    return barretenbergSyncSingleton
  }

  static getSingleton() {
    if (!barretenbergSyncSingleton) {
      throw new Error("First call BarretenbergSync.initSingleton() on bb-rn module.")
    }
    return barretenbergSyncSingleton
  }
}

let barretenbergSyncSingletonPromiseTest: Promise<BarretenbergSyncTest>
let barretenbergSyncSingletonTest: BarretenbergSyncTest

export class BarretenbergSyncTest extends BarretenbergApiSyncTest {
  private constructor() {
    super()
  }

  private static async new(logger: (msg: string) => void = createDebugLogger("bb_native_sync")) {
    if (!nativeModule) {
      throw new Error(
        "Barretenberg native module not available. Make sure bb-swift is properly linked.",
      )
    }

    logger("Initializing Barretenberg sync with native bridge")
    return new BarretenbergSyncTest()
  }

  static async initSingleton(logger: (msg: string) => void = createDebugLogger("bb_native_sync")) {
    if (!barretenbergSyncSingletonPromiseTest) {
      barretenbergSyncSingletonPromiseTest = BarretenbergSyncTest.new(logger)
    }

    barretenbergSyncSingletonTest = await barretenbergSyncSingletonPromiseTest
    return barretenbergSyncSingletonTest
  }

  static getSingleton() {
    if (!barretenbergSyncSingletonTest) {
      throw new Error("First call BarretenbergSyncTest.initSingleton() on bb-rn module.")
    }
    return barretenbergSyncSingletonTest
  }
}
