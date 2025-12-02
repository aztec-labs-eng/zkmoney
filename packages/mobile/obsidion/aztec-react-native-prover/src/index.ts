/**
 * @obsidion/aztec-react-native-prover
 *
 * Standalone React Native prover for Aztec Protocol.
 * Uses native Barretenberg bindings via bb-rn.js for efficient proof generation.
 *
 * Usage:
 * ```typescript
 * import { BBRNPrivateKernelProver } from '@obsidion/aztec-react-native-prover'
 * import { NativeACVMSimulator } from '@aztec/simulator/client'
 *
 * const simulator = new NativeACVMSimulator()
 * const prover = new BBRNPrivateKernelProver(simulator)
 *
 * // Pass to PXE creation options
 * const pxe = await createPXE(node, config, { prover })
 * ```
 */

export { BBRNPrivateKernelProver } from './bb-react-native-prover.js';
