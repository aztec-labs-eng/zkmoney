---
title: The native Chonk prover for mobile
---

# The native Chonk prover for mobile

The mobile app runs the v6 wallet in a hidden web view. The web view's PXE simulates a transaction and builds its witnesses, then hands the last and heaviest step, the Chonk proof, to native code. `packages/mobile-prover` builds that native code: barretenberg at a pinned commit behind one C function, as one dynamic framework per Aztec major version for iOS, and one shared library per ABI and Aztec major version for Android.

Nothing built is committed. The package holds a pin per Aztec version, a wrapper of about 60 lines, a JNI entry of about 50 lines for Android, and the scripts that build and test them.

## What the iOS app gets

`pnpm --filter @obsidion/mobile-prover build:xcframework v6` writes `packages/mobile-prover/dist/ZkmProverV6.xcframework`. It has two slices, iOS arm64 and iOS simulator arm64, of 17 MB each, for iOS 18.4 and later. Each slice exports one symbol:

```c
int zkm_prove_v6(const char* inputs_path, const char* out_dir, const char* crs_dir,
                 int low_memory, char* err, int err_len);
```

The framework's header, built from `src/zkm_prover.h.in`, says what each argument means and what the call leaves behind. Three measurements add to it:

- `crs_dir` grows to what the largest transaction proven needs. For the transactions below, a proof downloads about 17 MB and the folder then holds about 65 MB.
- Low memory mode needs free disk space for its files. On the transactions below, the resident size less the footprint, 200 to 500 MB, is a lower bound. No run on Apple measured the files themselves. On Linux they peaked at 196 to 549 MB ([Android parity test](#android-parity-test)).
- After one low memory proof, a normal proof in the same process keeps the low memory allocator and MSM memory budget. Its memory and time are then not the ones measured below.

The framework and the symbol carry the Aztec major version, so a v7 build links beside this one. During a migration the app ships both and calls the one that matches the deployment. Each framework holds its own copy of barretenberg and exports nothing but its entry point, so the symbols of two copies cannot collide. Static libraries cannot do this: two copies of barretenberg in one binary define the same symbols. The copies do share `TMPDIR`, where low memory mode names its files by process, so the app proves with one version at a time.

The wrapper (`src/zkm_prover.cpp`) holds no proving logic. It calls four functions of barretenberg's C++ API: `set_slow_low_memory`, `srs::init_net_crs_factory`, `ChonkAPI::prove` and `ChonkAPI::proof_stats`. The last two are what `bb prove --scheme chonk` and `bb proof_stats --scheme chonk` run.

## What the Android app gets

`pnpm --filter @obsidion/mobile-prover build:android v6` writes one shared library per ABI, for Android 9 (API 28) and later:

- `packages/mobile-prover/dist/android/arm64-v8a/libzkm_prover_v6.so`, 32 MB, for phones;
- `packages/mobile-prover/dist/android/x86_64/libzkm_prover_v6.so`, 37 MB, for the x86_64 emulator.

`dist/ZkmProverV6.android.json` records each library's sha256 and size, its minimum API level, the libraries it needs, and the NDK version. Each library keeps its symbol table, about 6 MB, so a native crash can be symbolized. The app's packaging may strip it.

Each library exports two symbols and nothing else:

```c
int zkm_prove_v6(const char* inputs_path, const char* out_dir, const char* crs_dir,
                 int low_memory, char* err, int err_len);
jstring Java_money_zk_walletengine_ZkmProverV6_prove(JNIEnv* env, jclass prover, jstring inputs_path,
                                                     jstring out_dir, jstring crs_dir, jboolean low_memory);
```

The first is the iOS function, built from the same `src/zkm_prover.cpp`. The second is the JNI entry for this Kotlin declaration. `src/zkm_prover_jni.cpp` implements it by calling the first, so both platforms prove through one function.

```kotlin
package money.zk.walletengine

object ZkmProverV6 {
    @JvmStatic external fun prove(inputsPath: String, outDir: String, crsDir: String, lowMemory: Boolean): String?
}
```

`prove` returns null once the proof is written, and the reason otherwise. Its arguments mean what the C header says. The app loads the library with `System.loadLibrary("zkm_prover_v6")` and calls `prove` on a thread with an 8 MB stack. The library and the JNI class carry the Aztec major version, as the framework does, so a v7 library can load beside this one.

Five facts shape the app's side.

- **The library holds its own libc++, and it is Zig's.** Barretenberg's Android presets compile with Zig, against Zig's libc++ headers: LLVM 20's, in the namespace `std::__1`. The NDK's `c++_static` is another libc++, LLVM 21's in `std::__ndk1`, so the compiled objects cannot link against it. Zig links each library instead, with its own libc++ inside, and a version script makes every symbol but the two entry points local, libc++'s with them. So the app ships no `libc++_shared.so` for the prover, and nothing in the library can collide with React Native's libc++.
- **The allocator is the system's.** Barretenberg replaces `operator new` on Apple only. On Android each library allocates with bionic's `malloc`, and frees what it allocates itself: the entry points pass no object across.
- **Low memory mode needs `TMPDIR`.** It writes its files to `TMPDIR`. Android sets `TMPDIR` to the app's cache folder from Android 13 only. Without it, the library's libc++ falls back to `/data/local/tmp`, which an app cannot write, and a low memory proof fails. So the app sets `TMPDIR` to its cache folder, with `Os.setenv`, before its first low memory proof. No device has shown either behavior: they come from Android's and libc++'s sources.
- **A full disk fails the proof.** On Android, barretenberg reserves each file's blocks with `posix_fallocate`, so a disk that fills should end the proof with an error, not kill the app as on iOS. No run has filled a disk.
- **Thread-local storage is emulated, with the NDK's code.** At API 28 every access to a thread-local variable calls `__emutls_get_address`. Each library takes that function from the NDK's compiler-rt and not from Zig's, whose version gives some threads a garbage address ([why](#android-build)). Barretenberg reads thread-local variables in its thread pool and its random engine, not in its arithmetic. No device measured the cost.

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

- **The commit can disappear.** GitHub serves it while the PR's branch holds it, and the branch was rebased on 2026-11-02. A machine that has the source in its cache does not notice. A fresh one fails at the fetch, and the release workflow fetches it on every run. Mirror the commit to a repository the team owns and point `barretenberg.repo` there.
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
4. It compiles the wrapper, links each slice with only the entry point exported, wraps each as a framework with the privacy manifest in `src/PrivacyInfo.xcprivacy`, and joins the two with `xcodebuild -create-xcframework`. It refuses a slice that imports a C function of one of Apple's required-reason API categories, such as `stat`, when the manifest does not declare that category ([The production build's settings](./README.md#the-production-builds-settings)).

A first build takes about 4 minutes on an M5 Pro and leaves 1.4 GB in the cache. Later builds reuse it. One build at a time may use a cache: nothing locks it. `dist/ZkmProverV6.json` records each slice's sha256 and the Xcode version.

The build departs from upstream's release build in four places. Each goes when upstream changes what forces it. No upstream issue asks for these changes yet.

| Departure | Why | Goes when |
| --- | --- | --- |
| A link to Xcode's SDK at `ios-sdk/` inside the source. | The iOS presets read the SDK's headers from there, and upstream's CI downloads them. | The presets take the SDK's path as a setting. |
| A `clang-format-20` on `PATH` that runs Xcode's `clang-format`. | Barretenberg's constants step formats its header with a tool of that name, and fails without it. | The constants step skips formatting when the tool is missing. |
| `api_objects` is built and linked beside `bb-external`. | `ChonkAPI` belongs to the `bb` command line, and `bb-external` leaves it out. | `bb-external` holds `ChonkAPI`. |
| Xcode compiles libdeflate. | `bb-external` does not hold libdeflate, which unpacks the steps, and Zig fails on it for the simulator. | `bb-external` holds libdeflate. |

The slices' minimum is iOS 18.4, which the pin sets as `minimumIos`. Barretenberg's presets compile for iOS 16.3. But Zig compiles against its own libc++ headers, which assume the libc++ of their own release whatever the minimum, and Xcode's linker accepts any symbol of the current SDK. So each slice imports the destructor, the vtable and the typeinfo of `std::bad_function_call` from the system's libc++, which has them from iOS 18.4. Below that, the slice would not load. The build fails when a slice imports a libc++ feature that the SDK's `__configuration/availability.h` dates after the slice's minimum. In a build that was not kept, defining that destructor in the wrapper removed the three imports and passed the check at iOS 16.3. No iOS 16 or 17 system was there to load the result.

The pin fixes barretenberg's source and its compiler. Two things stay open. Barretenberg's build fetches libdeflate and cpp-httplib by tag, as upstream's release build does. Xcode supplies the linker, the SDK and libdeflate's compiler. On one machine with Xcode 27.2, rebuilding barretenberg from an empty cache gave byte-identical slices. So did two runs of the release workflow on GitHub's `xcode-27` runners, with Xcode 27.2 (27B52), on 2026-11-19. An M1 Max with Xcode 26.4.1 built slices of the same size with other bytes, so two machines with different Xcodes do not build the same framework.

## Android build

The Android build needs Linux on x86_64 with Node, pnpm, git, curl, tar, xz and unzip. It fetches everything else into the same cache as the iOS build and checks each download against the sha256 in the pin.

```sh
pnpm --filter @obsidion/mobile-prover build:android v6
```

The script does four things.

1. It fetches Zig 0.15.1, CMake 3.31.12 and Ninja 1.13.2 for Linux, and NDK r30 (30.0.16248370), the latest stable NDK on 2026-11-16. The pin keeps each host's tools under its own key, `darwin-arm64` or `linux-x64`, and the NDK under `ndk.linux-x64`.
2. It checks out the pinned commit as the iOS build does.
3. It builds three targets with barretenberg's `arm64-android` and `x86_64-android` presets, at API 28: `bb-external`, `api_objects` and `libdeflate_static`.
4. It compiles the wrapper and the JNI entry with the command barretenberg's build uses for its own Chonk API file. Zig links each library against the NDK's API 28 stubs with `--no-undefined`, so a symbol that Android 9 lacks fails the link. The link takes `__emutls_get_address` from the NDK's `emutls.c.o`, ahead of Zig's compiler-rt. Then the NDK's `llvm-nm` and `llvm-readelf` check each library. The build fails when a library exports anything but its two entry points, needs a library other than `libc.so`, `libm.so`, `libdl.so`, `liblog.so` and `libandroid.so`, has a load segment that is not aligned to 16 KB, has text relocations, or has an ELF TLS segment while its minimum is below API 29.

Both libraries need `libc.so` and `libdl.so` and nothing else. Each aligns its four load segments to 16 KB, which Google Play requires for Android 15's 16 KB pages, and carries the NDK's note that names API 28.

A first build from an empty cache took 13.5 minutes on an 8-core AMD EPYC cloud machine with 31 GB, downloads included. It left 3.4 GB in the cache, 2.3 GB of it the NDK, and 123 MB in Zig's own cache (`~/.cache/zig`), which holds the libc++ that Zig compiles for each target. Later builds reuse both. A second build from an empty cache on the same machine gave byte-identical libraries, before the link took the NDK's `emutls.c.o`. Since then two links of the `x86_64` library have given the same bytes, but no build from an empty cache has run. The release workflow builds them on GitHub's standard Linux runner. There, two builds from an empty cache on 2026-11-19 took 82 and 46 minutes and gave byte-identical libraries. The workflow keeps them in GitHub's cache for later runs with the same inputs. Nothing has compared the runner's libraries with the 8-core machine's.

The `x86_64` library runs on any x86-64 processor. Its preset names no CPU, so the library has none of barretenberg's x86-64 assembly, which needs BMI2 and ADX: it holds no `mulx` or `adcx` instruction. Its only code beyond baseline x86-64 is libdeflate's CRC32, which checks the processor before it runs. On the parity test's machine, the release's `bb`, which has that assembly but is built from the `v6.0.0` tag, and the Linux library of the parity test, which has the same baseline code as the `x86_64` library, each proved `ecdsar1+transfer_0_recursions+sponsored_fpc` in about 3.4 s. So on that transaction the assembly's absence did not show.

The build departs from upstream's release build in seven places. Upstream releases the Android static libraries only (`barretenberg-static-arm64-android.tar.gz` and `barretenberg-static-x86_64-android.tar.gz`), so nothing upstream links an Android library to compare with. No upstream issue asks for these changes yet.

| Departure | Why | Goes when |
| --- | --- | --- |
| A link to the NDK's headers and libraries at `android-sysroot/usr` inside the source. | The Android presets read the sysroot's headers from there, and upstream's CI fills it with an extract of an older NDK from a third party's release (`spacedriveapp/ndk-sysroot`). | The presets take the sysroot's path as a setting. |
| A `clang-format-20` on `PATH` that does nothing. | Barretenberg's constants step formats its header with a tool of that name, and fails without it. The NDK has no clang-format, so the header keeps the generator's layout. Its tokens are the same. | The constants step skips formatting when the tool is missing. |
| Presets `arm64-android-api28` and `x86_64-android-api28`, in barretenberg's user presets file, inherit upstream's two and add `.28` to Zig's target. | Upstream's presets compile for Zig's default level, API 29. At API 29 a thread-local variable takes an ELF TLS segment, which Android loads from Android 10 only. At API 28 Zig emulates thread-local storage instead. | The presets take the API level as a setting, or the app's minimum reaches API 29. |
| `api_objects` is built and linked beside `bb-external`. | `ChonkAPI` belongs to the `bb` command line, and `bb-external` leaves it out. | `bb-external` holds `ChonkAPI`. |
| `libdeflate_static` is built and linked beside `bb-external`. | `bb-external` does not hold libdeflate, which unpacks the steps. | `bb-external` holds libdeflate. |
| Zig links each library, with its own libc++, against the NDK's libc through a `ZIG_LIBC` file. | The presets build static libraries only, and Zig has no Android libc of its own. The objects need Zig's libc++, which the NDK's linker does not have. | Upstream releases an Android shared library, or a link step for one. |
| The link takes `emutls.c.o` from the NDK's compiler-rt (`libclang_rt.builtins-<arch>-android.a`), ahead of Zig's compiler-rt. | Below API 29 every access to a thread-local variable calls `__emutls_get_address`. In Zig 0.15.1's compiler-rt, `allocSlice` gives the table that a thread builds on its first access one slot fewer than it allocates, so the last slot is never set to null. A thread whose first thread-local variable has index 16 or more reads that slot and takes whatever the allocator left there as the variable's address. Barretenberg's pool threads start on such a variable: with Zig's version, the x86_64 library crashed in `ThreadPool::worker_loop` on the emulator in every run. A Linux test of Zig's `emutls.zig` got the address `0xabababababababab`, the bytes the test had left on the heap, and the same test with the NDK's object got a valid one. Both compiler-rts define the symbol weak, and Zig puts its own after every input, so the link keeps the NDK's. | Zig's compiler-rt fixes `allocSlice`. Zig's `master` still has that code on 2026-11-16. |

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

## Android parity test

```sh
pnpm --filter @obsidion/mobile-prover test:parity v6 --android
```

The test runs on Linux x86_64 and needs no phone. It links a library for Linux as the Android build links one: the same two sources, the same barretenberg targets and flags, Zig and the same version script, with barretenberg's `amd64-linux` preset, the Android presets' `BB_LITE` and no AVM transpiler. It proves the 11 transactions in normal and in low memory mode and checks the same four things as the iOS test, with the `bb` of the v6.0.0 release for Linux (`barretenberg-amd64-linux.tar.gz`) as the verifier. Then it checks the libraries that `build:android` wrote: each one's sha256 against the build's record, and the build's own checks of its exports, the libraries it needs and its alignment.

The Linux library is not an Android one. It runs on glibc, not bionic, and with native thread-local storage, so the test cannot catch a fault in emulated thread-local storage. It passed while the Android libraries still had Zig's `__emutls_get_address`, which crashed on Android. It shares the rest: the compiler, the sources, the flags and the baseline x86-64 code of the `x86_64` library.

`test/measure.c` launches each proof and reports its wall time, its CPU time, its peak resident size, its peak anonymous resident size, and the most that the free space of `TMPDIR`'s disk fell. The kernel keeps the peak of the first size only, so the other two are sampled every millisecond. The anonymous size is Linux's nearest number to iOS's footprint: low memory mode moves polynomials out of anonymous memory into files, which the disk number counts. The test points `TMPDIR` at a folder on the machine's disk, as an app points it at its cache folder.

These results are from one run on an 8-core AMD EPYC cloud machine with 31 GB, Ubuntu 24.04 and Linux 6.1, on 2026-11-16. Each run also writes its results to `build/v6/parity/linux-x64/parity.json`. "Files" is the most the free space of the disk under `TMPDIR` fell.

| Transaction | Hiding kernel | Normal: time | anonymous | resident | Low memory: time | anonymous | resident | files |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `deploy_ecdsar1+sponsored_fpc` | to rollup | 3.9 s | 226 MB | 244 MB | 4.9 s | 43 MB | 240 MB | 196 MB |
| `deploy_schnorr+sponsored_fpc` | to rollup | 3.6 s | 225 MB | 243 MB | 4.3 s | 42 MB | 237 MB | 196 MB |
| `ecdsar1+amm_add_liquidity_1_recursions+sponsored_fpc` | to public | 5.7 s | 234 MB | 250 MB | 7.2 s | 45 MB | 247 MB | 203 MB |
| `ecdsar1+deploy_tokenContract_with_registration+sponsored_fpc` | to public | 3.9 s | 233 MB | 249 MB | 4.8 s | 43 MB | 246 MB | 203 MB |
| `ecdsar1+storage_proof_7_layers+sponsored_fpc` | to public | 10.5 s | 613 MB | 625 MB | 13.0 s | 102 MB | 601 MB | 549 MB |
| `ecdsar1+token_bridge_claim_private+sponsored_fpc` | to public | 3.2 s | 234 MB | 250 MB | 4.3 s | 40 MB | 246 MB | 203 MB |
| `ecdsar1+transfer_0_recursions+private_fpc` | to public | 4.1 s | 234 MB | 250 MB | 5.7 s | 45 MB | 246 MB | 203 MB |
| `ecdsar1+transfer_0_recursions+sponsored_fpc` | to rollup | 3.0 s | 227 MB | 243 MB | 3.7 s | 42 MB | 239 MB | 196 MB |
| `ecdsar1+transfer_1_recursions+private_fpc` | to public | 4.4 s | 234 MB | 250 MB | 6.1 s | 46 MB | 247 MB | 203 MB |
| `ecdsar1+transfer_1_recursions+sponsored_fpc` | to rollup | 3.4 s | 226 MB | 242 MB | 4.4 s | 41 MB | 239 MB | 196 MB |
| `schnorr+deploy_tokenContract_with_registration+sponsored_fpc` | to public | 3.5 s | 233 MB | 251 MB | 5.1 s | 45 MB | 244 MB | 203 MB |

The `bb` of the v6.0.0 release for Linux verified all 22 proofs, rejected each with one bit flipped, and compressed each to the same bytes as the library. Both Android libraries passed the build's checks again.

Low memory mode's files took 196 to 549 MB of disk at their peak, which the iOS measurements could only bound. Normal mode wrote none. Low memory mode's anonymous peak, 40 to 102 MB, is close to the Mac's footprint of 45 to 116 MB. Normal mode's peak here is about half the Mac's footprint. Nobody has looked into why.

Each proof ran in its own process, after an unmeasured run of the same proof that filled the CRS folder. A proof used about five of the machine's eight cores on average. A phone is slower than this machine and pays more to write the files. One transaction has run on Android, on the x86_64 emulator ([What is missing](#what-is-missing)).

## Move to a new Aztec version

A new version is a new pin, built beside the old one.

1. Copy `pins/v6.json` to `pins/v7.json`. The file name is the pin's name. The framework and the symbol take their names from the major of `aztecVersion`: `ZkmProverV7` and `zkm_prove_v7`.
2. Set `aztecVersion`. Set `barretenberg.commit` to the commit of the release's tag: `git ls-remote https://github.com/AztecProtocol/aztec-packages.git v7.0.0`.
3. Set `parity.verifier.darwin-arm64` to the release's `barretenberg-arm64-darwin.tar.gz` and `parity.verifier.linux-x64` to its `barretenberg-amd64-linux.tar.gz`, each with its sha256: `gh release view v7.0.0 --repo AztecProtocol/aztec-packages --json assets`.
4. Set `parity.inputs` from `barretenberg/cpp/scripts/chonk-inputs.hash` at that commit. The hash is the first 16 hex digits of the archive's sha256, and the archive is `bb-chonk-inputs-<hash>.tar.gz` at the same URL.
5. Set `parity.hidingKernelVks` to the sha256 of the two hiding kernel keys of that version's protocol circuits. With that version's toolchain installed:

   ```sh
   node -e 'const fs=require("fs"),c=require("crypto");for(const n of ["rollup","public"]){const j=JSON.parse(fs.readFileSync(`${process.argv[1]}/hiding_kernel_to_${n}.json`));console.log(n,c.createHash("sha256").update(Buffer.from(j.verificationKey.bytes,"hex")).digest("hex"))}' ~/.aztec/versions/7.0.0/node_modules/@aztec-labs/noir-protocol-circuits-types/artifacts
   ```

6. Check each host's `tools.<host>.zig` against `zig_version` in `build-images/src/Dockerfile` at that commit. A newer Zig has newer libc++ headers: add the features that `availability.h` dates after the old Zig's libc++ release to `LIBCXX_SINCE` in `scripts/lib.mjs`.
7. Run `build:xcframework v7` and `test:parity v7` on a Mac, and `build:android v7` and `test:parity v7 --android` on Linux. A changed barretenberg API fails where the wrapper compiles. Fix the wrapper there. If the two versions then need different wrappers, give each pin its own source file.
8. Give the app the new framework and its handler ([Proving](./README.md#proving)), and the new Android libraries with a Kotlin object `money.zk.walletengine.ZkmProverV7`, whose name the JNI entry takes.
9. Keep `pins/v6.json` while a deployment still verifies v6 proofs, then delete it.

A patch release of the same major replaces the pin's values in place.

## What is missing

- No CI job tests the libraries. The release workflow, `.github/workflows/mobile-eas.yml`, builds both: the XCFramework on GitHub's `xcode-27` runner with Xcode 27.2, and the Android libraries on Linux. It caches each by the pin, the prover's scripts and sources and, for iOS, the Xcode, so a release reuses the last build of the same inputs ([releasing the app](./README.md#releasing-the-app)). The parity tests run on no runner.
- No system older than iOS 26.0 has loaded the library. The build's check of a slice's imports covers the libc++ features that Apple dates, up to the libc++ of the pinned Zig, and no other symbol. `test:parity v6 --simulator` in an iOS 18.4 simulator would test the minimum itself. That runtime has to be installed by hand: `xcodebuild -downloadPlatform` of Xcode 27.2 offers none older than iOS 26.0.
- The XCFramework is published nowhere. A developer builds it and copies it into the app with `pnpm prover:sync` ([how](../../packages/mobile/README.md#prove-natively)). The Android libraries are published nowhere either. A run of the release workflow keeps the ones it built as artifacts for 30 days, and its summary lists their hashes.
- The `arm64-v8a` library has run on one phone, Théo's Pixel 7a with Android 16. There the app loaded it and proved staging payments through its handler, in normal memory mode: in 12.49 seconds on 2026-11-17 and in 10.98 seconds on 2026-11-18, each with the 16 MiB CRS download. The payments went through, so the network accepted their proofs ([the Android app](./android.md#what-was-measured)). Low memory mode has not run on a phone.
- One of the parity test's transactions has run on Android, on the x86_64 emulator. On 2026-11-16 a probe app with a minimum of API 28 loaded the `x86_64` library with `System.loadLibrary` on the cloud Pixel 7 image: Android 14 (API 34), `sdk_gphone64_x86_64`, 6 cores and 8 GB. On a thread with an 8 MB stack, in one process, with `TMPDIR` set to the app's cache folder and an empty CRS folder, it proved `ecdsar1+transfer_0_recursions+sponsored_fpc` in normal mode and then in low memory mode. The normal proof took 7586 ms, which includes the download of the 16 MiB CRS. The low memory proof took 4497 ms. The `bb` of the v6.0.0 release for Linux verified both proofs, rejected each with one bit flipped, and compressed each to the same bytes as the library. Neither library has run on an Android older than 14, so Android 9, the minimum, is untested. No other parity transaction has run on Android. The JNI entry's error results, for a missing file and a null path, have run only under Java 21 on Linux with `-Xcheck:jni`, with the parity test's library.
- The Android build runs on Linux x86_64 only. The pin has an NDK for `linux-x64` alone, and no Mac has tried Zig's Android link.
