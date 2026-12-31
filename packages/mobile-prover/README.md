# mobile-prover

The native Chonk prover of the mobile app: barretenberg at a pinned commit behind one C function, built as one dynamic framework per Aztec major version for iOS, and one shared library per ABI for Android.

```sh
pnpm --filter @obsidion/mobile-prover build:xcframework v6        # dist/ZkmProverV6.xcframework
pnpm --filter @obsidion/mobile-prover build:xcframework v6-metal  # the same, with a GPU share of each commitment (test pin)
pnpm --filter @obsidion/mobile-prover test:parity v6              # prove on this Mac, verify with bb 6.0.0
pnpm --filter @obsidion/mobile-prover test:parity v6 --simulator  # the built framework, in the booted iOS simulator
pnpm --filter @obsidion/mobile-prover build:android v6            # dist/android/<abi>/libzkm_prover_v6.so
pnpm --filter @obsidion/mobile-prover test:parity v6 --android    # prove on Linux, verify with bb 6.0.0, check the built Android libraries
```

The iOS commands need an Apple silicon Mac with Xcode. The Android build needs an Apple silicon Mac or Linux x86_64, and the Android parity test needs Linux x86_64, each with Node, pnpm, git, curl, tar, xz and unzip. Every other tool, the NDK among them, is fetched into the build cache and checked against the pin.

Both builds also write `dist/zkm-prover-v6-crs/bn254_g1_compressed.dat`: the first 2^18 points of the BN254 CRS, 8 MiB, checked against the pin's `crs.sha256`. `pnpm prover:sync` ships it with the prover, and the app copies it into the prover's CRS folder before the first proof. Barretenberg reads that file before it downloads, so a proof of up to 2^18 points downloads no CRS.

With several simulators booted, `SIMULATOR=<name or UDID>` picks the one the parity test uses.

`BB_BUILD=<barretenberg/cpp build folder> test/metal_msm_bench.sh` checks and times the Metal MSM kernels alone against a macOS build of barretenberg's CPU MSM.

[The native Chonk prover for mobile](../../internal-docs/mobile/native-prover.md) gives the pin and its reason, what each build needs and where it departs from upstream, the tests' measurements, and the steps to move to a new Aztec version.
