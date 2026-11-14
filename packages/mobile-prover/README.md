# mobile-prover

The native Chonk prover of the mobile app: barretenberg at a pinned commit behind one C function, built as one dynamic framework per Aztec major version.

```sh
pnpm --filter @obsidion/mobile-prover build:xcframework v6        # dist/ZkmProverV6.xcframework
pnpm --filter @obsidion/mobile-prover test:parity v6              # prove on this Mac, verify with bb 6.0.0
pnpm --filter @obsidion/mobile-prover test:parity v6 --simulator  # the built framework, in the booted iOS simulator
```

With several simulators booted, `SIMULATOR=<name or UDID>` picks the one the parity test uses.

[The native Chonk prover for mobile](../../docs/mobile/native-prover.md) gives the pin and its reason, what the build needs, the test's measurements, and the steps to move to a new Aztec version.
