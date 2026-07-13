/**
 * Frozen-generation (v4) kernel-prover wrapper — the proving sibling of
 * sdk-mobile-v4. The impl is the vendored v4 prover SOURCE
 * (generations/v4/prover, cut by scripts/snapshot-v4.sh): 4.3.0 kernel ABIs +
 * witness conversion, which the live @obsidion/aztec-react-native-prover does
 * not carry (nightly VKs are 143 fields vs v4's 127).
 *
 * This dir is a V4_ORIGIN_MARKER (generationV4Resolver): the relative import
 * below lands under generations/v4, so the impl's own @aztec/@obsidion imports
 * resolve into the v4 physical install — except the native-fork shadows
 * (@aztec/bb.js et al) and @obsidion/proving-progress, which route to the
 * shared live copies. Plain JS with a hand-written index.d.ts so tsc never
 * typechecks the v4-typed impl source against the nightly workspace.
 */
import { BBRNPrivateKernelProver as V4KernelProverBase } from "../../../generations/v4/prover/src/index"
import { BarretenbergApiNative } from "@aztec/bb.js"

export class BBRNPrivateKernelProverV4 extends V4KernelProverBase {
  constructor(simulator, bbHybridName) {
    super(simulator)
    // The vendored prover field-initializes its bb api with the single-runtime
    // 'BBRN' handle; rebind to this generation's image before first use.
    if (bbHybridName) this.api = new BarretenbergApiNative(bbHybridName)
  }
}
