8. Phase 1 mobile-only perf: skip witnessMapToBytes by reusing witnessBinary
   Goal: reduce JS overhead when preparing executionSteps for proving by reusing the binary witness format already produced by the native ACVM path.

Thread through witnessBinary (format: repeated `[u32_be_index][32_byte_field]) from the simulator outputs into `executionSteps entries.
Mobile protocol simulation already returns witnessBinary alongside witness.
Keep this as a mobile-only enhancement (do not change upstream @aztec/stdlib types).
Update prepareStepsForNative(steps) to prefer an attached binary witness when present, else fall back to witnessMapToBytes(step.witness).
Implementation detail: carry witnessBinary either as an additional property on the step object (using as any) or by stashing it on the witness object wrapper -- whichever causes fewer call-site changes.
Expected impact:

Proving prep gets faster (less JS packing work, fewer allocations).
This does not change the ACVM execution itself; it only removes redundant JS-side re-serialization. 9) Phase 2 (optional) mobile-only perf: faster witgen by avoiding eager Map materialization
Goal: reduce witgen wall-clock by not always converting witnessBinary -> Map<number, Fr> when the caller can consume witnessBinary directly (e.g. ABI decode fast-path + proving pipeline).

For protocol circuit simulation, consider returning a lightweight object that always includes witnessBinary and only materializes witness Map lazily/on-demand.
This is an internal/mobile refactor; keep the external/expected interface stable where required.
For user/app circuits, preserve partialWitnessBinary where possible (instead of decoding immediately) and only decode when needed.
Expected impact:

Simulation can get faster when the Map is not needed.
More invasive than Phase 1; do this only if profiling shows Map materialization is a real bottleneck.
