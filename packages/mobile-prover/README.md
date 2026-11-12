# mobile-prover

The native Chonk prover of the mobile app: barretenberg at a pinned commit behind one C function, built as one dynamic framework per Aztec major version.

```sh
node packages/mobile-prover/scripts/build.mjs v6                 # dist/ZkmProverV6.xcframework
node packages/mobile-prover/scripts/parity.mjs v6                # prove on this Mac, verify with bb 6.0.0
node packages/mobile-prover/scripts/parity.mjs v6 --simulator    # the built framework, in the booted iOS simulator
```

[The native Chonk prover for mobile](../../docs/mobile/native-prover.md) gives the pin and its reason, what the build needs, the test's measurements, and the steps to move to a new Aztec version.
