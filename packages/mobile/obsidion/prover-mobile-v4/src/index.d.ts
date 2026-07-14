/**
 * Deliberately loose surface: the impl is v4-source (4.3.0 types) that must
 * never be typechecked against the nightly workspace. It duck-types the v4
 * PXE's PrivateKernelProver; the toolchain factory casts at the seam.
 */
export declare class BBRNPrivateKernelProverV4 {
  constructor(simulator: unknown, bbHybridName?: string)
}
