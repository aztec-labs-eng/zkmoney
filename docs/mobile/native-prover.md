---
title: The native Chonk prover for mobile
---

# The native Chonk prover for mobile

The mobile app runs the v6 wallet in a hidden web view. The web view's PXE simulates a transaction and builds its witnesses, then hands the last and heaviest step, the Chonk proof, to native code. `packages/mobile-prover` builds that native code: barretenberg at a pinned commit behind one C function, as one dynamic framework per Aztec major version.

Nothing built is committed. The package holds a pin per Aztec version, a wrapper of about 60 lines, and the scripts that build and test it.

## What the app gets

`pnpm --filter @obsidion/mobile-prover build:xcframework v6` writes `packages/mobile-prover/dist/ZkmProverV6.xcframework`. It has two slices, iOS arm64 and iOS simulator arm64, of 17 MB each, for iOS 18.4 and later. Each slice exports one symbol:

```c
int zkm_prove_v6(const char* inputs_path, const char* out_dir, const char* crs_dir,
                 int low_memory, char* err, int err_len);
```

The framework's header, built from `src/zkm_prover.h.in`, says what each argument means and what the call leaves behind. Three measurements add to it:

- `crs_dir` grows to what the largest transaction proven needs. For the transactions below, a proof downloads about 17 MB and the folder then holds about 65 MB.
- Low memory mode needs free disk space for its files. On the transactions below, the resident size less the footprint, 200 to 500 MB, is a lower bound. No run measured the files themselves.
- After one low memory proof, a normal proof in the same process keeps the low memory allocator and MSM memory budget. Its memory and time are then not the ones measured below.

The framework and the symbol carry the Aztec major version, so a v7 build links beside this one. During a migration the app ships both and calls the one that matches the deployment. Each framework holds its own copy of barretenberg and exports nothing but its entry point, so the symbols of two copies cannot collide. Static libraries cannot do this: two copies of barretenberg in one binary define the same symbols. The copies do share `TMPDIR`, where low memory mode names its files by process, so the app proves with one version at a time.

The wrapper (`src/zkm_prover.cpp`) holds no proving logic. It calls four functions of barretenberg's C++ API: `set_slow_low_memory`, `srs::init_net_crs_factory`, `ChonkAPI::prove` and `ChonkAPI::proof_stats`. The last two are what `bb prove --scheme chonk` and `bb proof_stats --scheme chonk` run.

## The pin

`pins/v6.json` pins barretenberg to commit `485c05775b718a14ee62761db1d3ead5b483065a` of `AztecProtocol/aztec-packages`. That commit is the head of [#25732](https://github.com/AztecProtocol/aztec-packages/pull/25732), "chore(bb): low memory mode", which is stacked on [#25731](https://github.com/AztecProtocol/aztec-packages/pull/25731), "chore(bb): footprint reduction". Both are open and target `next`. The build takes the commit as it is, with no patch.

Three tests on 2026-11-11 chose that commit over the `v6.0.0` tag (`0219f11d81`):

| Question | Test | Result |
| --- | --- | --- |
| Do the two PRs apply onto `v6.0.0`? | Cherry-pick their 37 commits onto the tag. | No. 31 apply and 6 conflict. "feat(bb): make the MSM batch memory budget configurable" builds on MSM changes that only `next` has, and five later commits build on it. |
| Does a build from the PR's head make proofs that v6.0.0 verifies? | The [parity test](#parity-test). | Yes. The `bb` of the v6.0.0 release verifies all 22 proofs, and compresses each to the same bytes as the library. |
| Is the tag's own low memory mode enough? | Build the same wrapper from the tag and prove `ecdsar1+transfer_0_recursions+sponsored_fpc`. | No. The peak footprint is 423 MB in low memory mode and 386 MB in normal mode. The pin's low memory mode peaks at 47 MB. |

Two facts explain the second result. `next` and the v6 release branch parted on 2026-09-23, and in October each took the same batch of proving-system fixes. Both commits also pin the same Chonk inputs (`barretenberg/cpp/scripts/chonk-inputs.hash`, `afe8389cb7f21295`), and upstream's CI checks each tree's verification keys against them.

### What the pin costs, and when it goes

The pin builds code that upstream has not merged. So it answers the four points that [the boundary rule](../../CLAUDE.md#workflow-rule-dont-copy-oxideaztec-logic-to-work-around-a-boundary) asks of an exception.

- **Rationale**: the [measurements](#parity-test). The pin's low memory mode cuts a proof's footprint seven to eleven times, and the tag has no mode that lowers it.
- **Upstream**: #25731 and #25732.
- **Drift test**: the parity test. It fails when the pinned build makes a proof that the release's `bb` rejects or compresses differently.
- **Removal**: when an Aztec release that the deployment verifies proofs of contains #25732, pin that release's commit and delete this section. Owner: the wallet team.

Four risks hold until then.

- **The commit can disappear.** GitHub serves it while the PR's branch holds it, and the branch was rebased on 2026-11-02. A machine that has the source in its cache does not notice. A fresh one fails at the fetch. Before CI or a release depends on the pin, mirror the commit to a repository the team owns and point `barretenberg.repo` there.
- **Upstream has not approved the code.** A prover cannot forge a proof, so the network is not at risk. But a prover holds the user's private inputs, and it is what makes a proof hide them. The PR changes how the translator deals its masking values. In low memory mode it also writes witness polynomials to files under `TMPDIR`, which it unlinks on creation and does not wipe. Ship to users from merged code, or after someone has read the diff.
- **A full disk kills the app.** Apple has no `posix_fallocate`, so low memory mode cannot reserve its files. When the disk fills mid-proof, the process dies with SIGBUS and the call never returns. The app must check free space before a low memory proof. Barretenberg's `storage_budget` could turn most of these into an error. The wrapper does not set it.
- **The framework's allocator is private.** On Apple, barretenberg replaces `operator new`, and in low memory mode maps each block of 128 KiB or more by itself. A framework that exports only its entry point keeps that replacement to itself, so libc++ keeps the system's. A large block that barretenberg's code allocates and libc++ frees would abort the process. Every low memory proof of the parity test, on the Mac and in the simulator, ran without one.

## Build

The build needs an Apple silicon Mac with Xcode, Node and pnpm. The package has no dependencies, so the build runs in a checkout with nothing installed. It fetches everything else into `~/.cache/obsidion-wallet/mobile-prover` (`OBSIDION_BUILD_CACHE` moves the cache root) and checks each download against the sha256 in the pin.

```sh
pnpm --filter @obsidion/mobile-prover build:xcframework v6
```

The script does four things.

1. It fetches Zig 0.15.1, CMake 3.31.12 and Ninja 1.13.2. Barretenberg cross-compiles with Zig, and 0.15.1 is the version of upstream's build image.
2. It checks out the pinned commit, limited to the folders barretenberg builds from, and refuses a checkout that has local changes. It does not check the files that git ignores there: the build folders and the headers barretenberg's build generates.
3. It builds two targets with barretenberg's own CMake presets, `arm64-ios` and `arm64-ios-sim`. `bb-external` is the static library that upstream releases for other languages to link. `api_objects` adds `ChonkAPI`.
4. It compiles the wrapper, links each slice with only the entry point exported, wraps each as a framework and joins the two with `xcodebuild -create-xcframework`.

A first build takes about 4 minutes on an M5 Pro and leaves 1.4 GB in the cache. Later builds reuse it. One build at a time may use a cache: nothing locks it. `dist/ZkmProverV6.json` records each slice's sha256 and the Xcode version.

The build departs from upstream's release build in four places. Each goes when upstream changes what forces it. No upstream issue asks for these changes yet.

| Departure | Why | Goes when |
| --- | --- | --- |
| A link to Xcode's SDK at `ios-sdk/` inside the source. | The iOS presets read the SDK's headers from there, and upstream's CI downloads them. | The presets take the SDK's path as a setting. |
| A `clang-format-20` on `PATH` that runs Xcode's `clang-format`. | Barretenberg's constants step formats its header with a tool of that name, and fails without it. | The constants step skips formatting when the tool is missing. |
| `api_objects` is built and linked beside `bb-external`. | `ChonkAPI` belongs to the `bb` command line, and `bb-external` leaves it out. | `bb-external` holds `ChonkAPI`. |
| Xcode compiles libdeflate. | `bb-external` does not hold libdeflate, which unpacks the steps, and Zig fails on it for the simulator. | `bb-external` holds libdeflate. |

The slices' minimum is iOS 18.4, which the pin sets as `minimumIos`. Barretenberg's presets compile for iOS 16.3. But Zig compiles against its own libc++ headers, which assume the libc++ of their own release whatever the minimum, and Xcode's linker accepts any symbol of the current SDK. So each slice imports the destructor, the vtable and the typeinfo of `std::bad_function_call` from the system's libc++, which has them from iOS 18.4. Below that, the slice would not load. The build fails when a slice imports a libc++ feature that the SDK's `__configuration/availability.h` dates after the slice's minimum. In a build that was not kept, defining that destructor in the wrapper removed the three imports and passed the check at iOS 16.3. No iOS 16 or 17 system was there to load the result.

The pin fixes barretenberg's source and its compiler. Two things stay open. Barretenberg's build fetches libdeflate and cpp-httplib by tag, as upstream's release build does. Xcode supplies the linker, the SDK and libdeflate's compiler. On one machine with Xcode 27.2, rebuilding barretenberg from an empty cache gave byte-identical slices. An M1 Max with Xcode 26.4.1 built slices of the same size with other bytes, so two machines with different Xcodes do not build the same framework.

## Parity test

```sh
pnpm --filter @obsidion/mobile-prover test:parity v6
```

The test needs no phone. It links the wrapper for macOS as the build links a slice, then proves the 11 transactions that upstream pins as its Chonk inputs. For each one, in normal and in low memory mode, it checks four things.

- The transaction ends in a hiding kernel whose verification key `@aztec-labs/noir-protocol-circuits-types@6.0.0` publishes (`hidingKernelVks` in the pin). A proof against another key says nothing about v6.
- The `bb` binary of the v6.0.0 release verifies the proof against that key.
- The same `bb` rejects the proof with one bit flipped.
- `proof.compressed` equals what that `bb` compresses the proof to.

`--simulator` runs the same checks with the simulator framework that the build wrote, inside the booted iOS simulator. It measures nothing. When several simulators are booted, the `SIMULATOR` environment variable picks one by name or UDID.

These results are from one run on an Apple M5 Pro (15 cores, 64 GB) with macOS 27.2, on 2026-11-12. The footprint is the number iOS limits an app by. It leaves out the files that low memory mode maps, which the resident size counts. Each run also writes its results to `build/v6/parity/<slice>/parity.json`.

| Transaction | Hiding kernel | Normal: time | footprint | resident | Low memory: time | footprint | resident |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `deploy_ecdsar1+sponsored_fpc` | to rollup | 1.2 s | 504 MB | 513 MB | 1.6 s | 48 MB | 247 MB |
| `deploy_schnorr+sponsored_fpc` | to rollup | 1.1 s | 501 MB | 510 MB | 1.5 s | 45 MB | 242 MB |
| `ecdsar1+amm_add_liquidity_1_recursions+sponsored_fpc` | to public | 1.7 s | 503 MB | 513 MB | 2.3 s | 50 MB | 255 MB |
| `ecdsar1+deploy_tokenContract_with_registration+sponsored_fpc` | to public | 1.3 s | 490 MB | 500 MB | 1.8 s | 52 MB | 256 MB |
| `ecdsar1+storage_proof_7_layers+sponsored_fpc` | to public | 4.1 s | 854 MB | 860 MB | 4.8 s | 116 MB | 620 MB |
| `ecdsar1+token_bridge_claim_private+sponsored_fpc` | to public | 1.2 s | 516 MB | 525 MB | 1.6 s | 46 MB | 251 MB |
| `ecdsar1+transfer_0_recursions+private_fpc` | to public | 1.5 s | 492 MB | 502 MB | 2.0 s | 50 MB | 255 MB |
| `ecdsar1+transfer_0_recursions+sponsored_fpc` | to rollup | 1.1 s | 422 MB | 431 MB | 1.4 s | 47 MB | 245 MB |
| `ecdsar1+transfer_1_recursions+private_fpc` | to public | 1.6 s | 494 MB | 504 MB | 2.0 s | 51 MB | 255 MB |
| `ecdsar1+transfer_1_recursions+sponsored_fpc` | to rollup | 1.1 s | 463 MB | 473 MB | 1.5 s | 47 MB | 245 MB |
| `schnorr+deploy_tokenContract_with_registration+sponsored_fpc` | to public | 1.2 s | 479 MB | 488 MB | 1.6 s | 48 MB | 253 MB |

A Mac with free memory never has to write the mapped files back, so low memory mode costs it little time. A phone will pay more, and low memory mode has not run on one. The device slice has run in the app on an iPhone 16 Pro with 8 GB, which takes normal mode by the app's rule. A proof there took about 4 seconds by the app's file dates, and nothing recorded its memory. Each proof ran in its own process, after an unmeasured run of the same proof that filled the CRS folder. The simulator runs, on iOS 27.0 and on iOS 26.0, each verified all 22 proofs.

The inputs are upstream's benchmark transactions. Their hiding kernels are the published v6.0.0 ones, but they use upstream's test accounts, not the wallet's passkey account. A transaction captured from the mobile app's web view would test the wallet's own circuits.

## Move to a new Aztec version

A new version is a new pin, built beside the old one.

1. Copy `pins/v6.json` to `pins/v7.json`. The file name is the pin's name. The framework and the symbol take their names from the major of `aztecVersion`: `ZkmProverV7` and `zkm_prove_v7`.
2. Set `aztecVersion`. Set `barretenberg.commit` to the commit of the release's tag: `git ls-remote https://github.com/AztecProtocol/aztec-packages.git v7.0.0`.
3. Set `parity.verifier` to the release's `barretenberg-arm64-darwin.tar.gz` and its sha256: `gh release view v7.0.0 --repo AztecProtocol/aztec-packages --json assets`.
4. Set `parity.inputs` from `barretenberg/cpp/scripts/chonk-inputs.hash` at that commit. The hash is the first 16 hex digits of the archive's sha256, and the archive is `bb-chonk-inputs-<hash>.tar.gz` at the same URL.
5. Set `parity.hidingKernelVks` to the sha256 of the two hiding kernel keys of that version's protocol circuits. With that version's toolchain installed:

   ```sh
   node -e 'const fs=require("fs"),c=require("crypto");for(const n of ["rollup","public"]){const j=JSON.parse(fs.readFileSync(`${process.argv[1]}/hiding_kernel_to_${n}.json`));console.log(n,c.createHash("sha256").update(Buffer.from(j.verificationKey.bytes,"hex")).digest("hex"))}' ~/.aztec/versions/7.0.0/node_modules/@aztec-labs/noir-protocol-circuits-types/artifacts
   ```

6. Check `tools.zig` against `zig_version` in `build-images/src/Dockerfile` at that commit. A newer Zig has newer libc++ headers: add the features that `availability.h` dates after the old Zig's libc++ release to `LIBCXX_SINCE` in `scripts/lib.mjs`.
7. Run `build:xcframework v7` and `test:parity v7`. A changed barretenberg API fails where the wrapper compiles. Fix the wrapper there. If the two versions then need different wrappers, give each pin its own source file.
8. Give the app the new framework and its handler ([Proving](./README.md#proving)).
9. Keep `pins/v6.json` while a deployment still verifies v6 proofs, then delete it.

A patch release of the same major replaces the pin's values in place.

## What is missing

- No CI job builds or tests the library. Both need a macOS runner.
- No system older than iOS 26.0 has loaded the library. The build's check of a slice's imports covers the libc++ features that Apple dates, up to the libc++ of the pinned Zig, and no other symbol. `test:parity v6 --simulator` in an iOS 18.4 simulator would test the minimum itself. That runtime has to be installed by hand: `xcodebuild -downloadPlatform` of Xcode 27.2 offers none older than iOS 26.0.
- The XCFramework is published nowhere. A developer builds it and copies it into the app with `pnpm prover:sync` ([how](../../packages/mobile/README.md#prove-natively)).
- There is no Android build. Barretenberg has `arm64-android` and `x86_64-android` presets.
