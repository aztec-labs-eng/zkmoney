# ProveTx Function Tree Timings (from provided run)

All percentages are relative to total `proveTx` time: 94,676 ms (100%).

## Breakdown

| Scope | Method                          | Time (ms) | % of proveTx |
| ----- | ------------------------------- | --------: | -----------: |
| Phase | 1) sync                         |       318 |        0.34% |
| Phase | 2) #executePrivate (simulation) |    18,937 |       20.01% |
| Phase | 3) #prove                       |    75,421 |       79.70% |
| Total |                                 |    94,676 |      100.00% |

---

### Breakdown #prove

| Index | Item                                                | Time (ms) | % of proveTx |
| ----- | --------------------------------------------------- | --------: | -----------: |
| 1     | Witness generation                                  |     6,987 |        6.65% |
| 2     | CRS load and initialization                         |    33,678 |       35.56% |
| 3     | Conversion/Serialize/Parse/Bridge of proving inputs |    19,010 |       20.07% |
| 4     | Proof generation itself (BBSwift inner proof)       |    16,197 |       17.10% |
| Total |                                                     |    75,421 |       79.70% |

### CRS details (ensureCRSInitialized)

| Step            | Time (ms) | Notes                      |
| --------------- | --------: | -------------------------- |
| BN254 load      |     4,439 | sizeG1=64.00MB sizeG2=128B |
| BN254 init      |    27,380 |                            |
| Grumpkin load   |       290 | sizeG1=4.00MB              |
| Grumpkin init   |     1,725 |                            |
| TOTAL (JS view) |    33,835 | from ensureCRSInitialized  |

Native SRS call timings (for reference):

- [BBNative][Perf][SRS] srs_init_srs total_ms=106; [BBSwift][Perf][SRS] srsInitSrs total_ms=105
- [BBNative][Perf][SRS] srs_init_grumpkin_srs total_ms=4; [BBSwift][Perf][SRS] srsInitGrumpkinSrs
  total_ms=4

Notes:

- [Perf][Proof] reported `CRS init ms=33888`; small differences vs the breakdown above are expected.

#### Non-proving overhead details (inside createClientIvcProof, excluding CRS):

Non-proving overhead details (inside createClientIvcProof, excluding CRS):

| Stage            | Item                                 | Time (ms) | % of proveTx |
| ---------------- | ------------------------------------ | --------: | -----------: |
| JS pre-bridge    | Serialize arguments (Array.from)     |     5,831 |        6.16% |
| Native pre-Swift | Parse JS array → Swift Data          |     6,317 |        6.67% |
| Convert          | toRNExecutionStep (ungzip+serialize) |     4,058 |        4.28% |
| Pack             | packSteps (msgpack)                  |         9 |        0.01% |
| Bridge overhead  | RN dispatch/marshalling remainder    |     2,795 |        2.95% |
| Total            | Non-proving overhead                 |    19,010 |       20.07% |

#### witness generation details

| Area               | Item                              | Time (ms) | % of proveTx |
| ------------------ | --------------------------------- | --------: | -----------: |
| Witness generation | Prefetch UpdatedClassIdHints      |     1,577 |        1.50% |
| Witness generation | Loop #1 total                     |       416 |        0.40% |
| Witness generation | Loop #2 total                     |       477 |        0.45% |
| Witness generation | Loop #3 total                     |       492 |        0.47% |
| Witness generation | Loop #4 total                     |       390 |        0.37% |
| Witness generation | Loop #5 total                     |     1,373 |        1.31% |
| Witness generation | Final RESET phase total           |     1,538 |        1.46% |
| Witness generation | TAIL phase total                  |       640 |        0.61% |
| Witness generation | HIDING phase total                |        83 |        0.08% |
| Total              | Private kernel witness generation |  6,986.59 |        6.65% |

---

#### Witness Generation Details per Loop

Notes:

- "createPrivateCallData" shows sub-steps logged per loop.
- "generate…Output" times are the full circuit witness generation for that step.
- `simulator.executeProtocolCircuit` is the ACVM exec time inside each generation.

##### Loop #1 (ObsidionAccount) — total 416 ms (0.40%)

| Category | Method                                      | Time (ms) | % of proveTx |
| -------- | ------------------------------------------- | --------: | -----------: |
| Prep     | createPrivateCallData (TOTAL)               |       237 |        0.23% |
|          | vkAsFieldsMegaHonk                          |        13 |        0.01% |
|          | VerificationKeyAsFields.fromKey             |         7 |        0.01% |
|          | oracle.getContractAddressPreimage           |         1 |        0.00% |
|          | oracle.getFunctionMembershipWitness         |       127 |        0.12% |
|          | oracle.getContractClassIdPreimage           |        80 |        0.08% |
|          | computeContractAddressFromInstance          |         1 |        0.00% |
|          | getProtocolContractLeafAndMembershipWitness |         5 |        0.00% |
|          | getUpdatedClassIdHints (cached)             |         0 |        0.00% |
|          | PrivateVerificationKeyHints.from            |         0 |        0.00% |
|          | PrivateCallData.from                        |         0 |        0.00% |
| Generate | generateInitOutput                          |       176 |        0.17% |
|          | simulator.executeProtocolCircuit (init)     |        20 |        0.02% |

##### Loop #2 (DevModule) — total 477 ms (0.45%)

| Category | Method                                      | Time (ms) | % of proveTx |
| -------- | ------------------------------------------- | --------: | -----------: |
| Prep     | createPrivateCallData (TOTAL)               |       154 |        0.15% |
|          | vkAsFieldsMegaHonk                          |         4 |        0.00% |
|          | VerificationKeyAsFields.fromKey             |         4 |        0.00% |
|          | oracle.getContractAddressPreimage           |         1 |        0.00% |
|          | oracle.getFunctionMembershipWitness         |        86 |        0.08% |
|          | oracle.getContractClassIdPreimage           |        57 |        0.05% |
|          | computeContractAddressFromInstance          |         1 |        0.00% |
|          | getProtocolContractLeafAndMembershipWitness |         0 |        0.00% |
|          | getUpdatedClassIdHints (cached)             |         0 |        0.00% |
|          | PrivateVerificationKeyHints.from            |         0 |        0.00% |
|          | PrivateCallData.from                        |         0 |        0.00% |
| Generate | generateInnerOutput                         |       319 |        0.30% |
|          | simulator.executeProtocolCircuit (inner)    |        35 |        0.03% |

##### Loop #3 (ObsidionDeployerFPC) — total 492 ms (0.47%)

| Category | Method                                      | Time (ms) | % of proveTx |
| -------- | ------------------------------------------- | --------: | -----------: |
| Prep     | createPrivateCallData (TOTAL)               |       184 |        0.18% |
|          | vkAsFieldsMegaHonk                          |         5 |        0.00% |
|          | VerificationKeyAsFields.fromKey             |         3 |        0.00% |
|          | oracle.getContractAddressPreimage           |         2 |        0.00% |
|          | oracle.getFunctionMembershipWitness         |       116 |        0.11% |
|          | oracle.getContractClassIdPreimage           |        55 |        0.05% |
|          | computeContractAddressFromInstance          |         3 |        0.00% |
|          | getProtocolContractLeafAndMembershipWitness |         0 |        0.00% |
|          | getUpdatedClassIdHints (cached)             |         0 |        0.00% |
|          | PrivateVerificationKeyHints.from            |         0 |        0.00% |
|          | PrivateCallData.from                        |         0 |        0.00% |
| Generate | generateInnerOutput                         |       306 |        0.29% |
|          | simulator.executeProtocolCircuit (inner)    |        34 |        0.03% |

##### Loop #4 (Dripper) — total 390 ms (0.37%)

| Category | Method                                      | Time (ms) | % of proveTx |
| -------- | ------------------------------------------- | --------: | -----------: |
| Prep     | createPrivateCallData (TOTAL)               |        67 |        0.06% |
|          | vkAsFieldsMegaHonk                          |         3 |        0.00% |
|          | VerificationKeyAsFields.fromKey             |         3 |        0.00% |
|          | oracle.getContractAddressPreimage           |         1 |        0.00% |
|          | oracle.getFunctionMembershipWitness         |        30 |        0.03% |
|          | oracle.getContractClassIdPreimage           |        28 |        0.03% |
|          | computeContractAddressFromInstance          |         2 |        0.00% |
|          | getProtocolContractLeafAndMembershipWitness |         0 |        0.00% |
|          | getUpdatedClassIdHints (cached)             |         0 |        0.00% |
|          | PrivateVerificationKeyHints.from            |         0 |        0.00% |
|          | PrivateCallData.from                        |         0 |        0.00% |
| Generate | generateInnerOutput                         |       320 |        0.30% |
|          | simulator.executeProtocolCircuit (inner)    |        35 |        0.03% |

##### Loop #5 (Token) — total 1,373 ms (1.31%)

| Category | Method                                      | Time (ms) | % of proveTx |
| -------- | ------------------------------------------- | --------: | -----------: |
| Prep     | createPrivateCallData (TOTAL)               |       997 |        0.95% |
|          | vkAsFieldsMegaHonk                          |         5 |        0.00% |
|          | VerificationKeyAsFields.fromKey             |         9 |        0.01% |
|          | oracle.getContractAddressPreimage           |         1 |        0.00% |
|          | oracle.getFunctionMembershipWitness         |       498 |        0.47% |
|          | oracle.getContractClassIdPreimage           |       480 |        0.46% |
|          | computeContractAddressFromInstance          |         2 |        0.00% |
|          | getProtocolContractLeafAndMembershipWitness |         0 |        0.00% |
|          | getUpdatedClassIdHints (cached)             |         0 |        0.00% |
|          | PrivateVerificationKeyHints.from            |         0 |        0.00% |
|          | PrivateCallData.from                        |         0 |        0.00% |
| Generate | generateInnerOutput                         |       368 |        0.35% |
|          | simulator.executeProtocolCircuit (inner)    |        40 |        0.04% |

##### Final RESET / TAIL / HIDING Phases

| Phase       | Method                                    | Time (ms) | % of proveTx |
| ----------- | ----------------------------------------- | --------: | -----------: |
| FINAL RESET | resetBuilder.build                        |     1,002 |        0.95% |
| FINAL RESET | generateResetOutput                       |       534 |        0.51% |
|             | simulator.executeProtocolCircuit (reset)  |        65 |        0.06% |
| TAIL        | getVkData (tail)                          |         1 |        0.00% |
| TAIL        | generateTailOutput                        |       639 |        0.61% |
|             | simulator.executeProtocolCircuit (tail)   |        88 |        0.08% |
| HIDING      | getVkData (hiding)                        |         0 |        0.00% |
| HIDING      | generateHidingToPublicOutput              |        82 |        0.08% |
|             | simulator.executeProtocolCircuit (hiding) |         4 |        0.00% |

---

### TODO: high-level #executePrivate breakdown

#### Convert step details (per-step timings; executed concurrently, do NOT sum to the total)

| #   | Function                                   | ungzip (ms) | serialize+ungzip (ms) |
| --- | ------------------------------------------ | ----------: | --------------------: |
| 1   | ObsidionAccount:entrypoint                 |         153 |                  3409 |
| 2   | private_kernel_init                        |         168 |                  3283 |
| 3   | DevModule:validate_stateless               |          85 |                  3194 |
| 4   | private_kernel_inner                       |         334 |                  2939 |
| 5   | ObsidionDeployerFPC:fee_entrypoint_private |          73 |                  2853 |
| 6   | private_kernel_inner                       |         316 |                  2626 |
| 7   | Dripper:drip_to_private                    |          76 |                  2543 |
| 8   | private_kernel_inner                       |         316 |                  2306 |
| 9   | Token:mint_to_private                      |         169 |                  2160 |
| 10  | private_kernel_inner                       |         317 |                  1919 |
| 11  | private_kernel_reset                       |         522 |                  1510 |
| 12  | hiding_kernel                              |          34 |                   600 |
| 13  | private_kernel_tail                        |         850 |                   809 |

#### Notes

- `#executePrivate` total (23,382 ms, 22.27%) represents the overall private execution phase.
  Per-function execution logs (e.g., `DevModule:validate_stateless` 2,063 ms,
  `ObsidionDeployerFPC:fee_entrypoint_private` 5,003 ms, `Token:mint_to_private` 2,451 ms,
  `Dripper:drip_to_private` 5,176 ms, `ObsidionAccount:entrypoint` 19,676 ms) overlap and are not
  additive; they are shown in your console for visibility but not repeated here to avoid double
  counting.
- Minor rounding may cause ±0.01% discrepancies when summing.

---

#### Fix for SRS init perf regression

- The 27s sits in JS marshalling, not native init. We send a 64MB G1 buffer (plus G2) through the RN
  bridge; `BarretenbergApiNative.srsInitSrs` converts that `Uint8Array` to a number[] (Array.from)
  before crossing. That conversion + bridge cost dominates (~tens of seconds on device). BBSwift’s
  106ms only measures the native call after bytes are already in native memory.

Fixes (fastest to best)

- Pass by reference, not by value:
  - Send a file path to the cached CRS and load it natively (avoid transferring 64MB via JS).
  - Or mmap/read in Swift/Rust directly from the cache the JS loader already wrote.
- Reduce JS copies:
  - Special-case `srs_init_srs`/`srs_init_grumpkin_srs` to use base64 strings (faster than
    number[]); add base64 decode in `parseData` (we can wire this).
  - Add the same serialize/bridge timers for SRS calls so the logs prove this.
- True zero-copy:
  - Use a JSI/TurboModule path that passes `ArrayBuffer` without materializing number[].
- Persist SRS in native:
  - Initialize once per session and reuse; skip re-sending bytes entirely.
