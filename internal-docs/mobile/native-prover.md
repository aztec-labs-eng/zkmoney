---
title: The native Chonk prover for mobile
---

# The native Chonk prover for mobile

The mobile app runs the v6 wallet in a hidden web view. The web view's PXE simulates a transaction and builds its witnesses, then hands the last and heaviest step, the Chonk proof, to native code. `packages/mobile-prover` builds that native code: barretenberg at the commit of an Aztec release behind three C functions, as one dynamic framework per Aztec major version for iOS, and one shared library per ABI and Aztec major version for Android.

Nothing built is committed. The package holds a pin per Aztec version, a wrapper of about 220 lines, JNI entries of about 90 lines for Android, and the scripts that build and test them.

## What the iOS app gets

`pnpm --filter @obsidion/mobile-prover build:xcframework v6` writes `packages/mobile-prover/dist/ZkmProverV6.xcframework`. It has two slices, iOS arm64 and iOS simulator arm64, of 17 MB each, for iOS 18.4 and later. Each slice exports three symbols:

```c
int zkm_prove_v6(const char* inputs_path, const char* out_dir, const char* crs_dir,
                 int low_memory, char* err, int err_len);
int zkm_stream_step_v6(const char* step_path, const char* crs_dir, int first, char* err, int err_len);
int zkm_stream_finish_v6(const char* out_dir, char* err, int err_len);
```

The first proves a whole transaction's steps. The other two prove a [streamed proof](#streamed-proofs).

The framework's header, built from `src/zkm_prover.h.in`, says what each argument means and what the call leaves behind. Three measurements add to it:

- `crs_dir` grows to what the largest transaction proven needs. For the transactions below, a proof downloads about 17 MB and the folder then holds about 65 MB. These measurements started from an empty folder, which the app seeds before a proof ([Proving](./README.md#proving)).
- Low memory mode saves no memory at this pin. Barretenberg 6.0.0 backs each large polynomial with a file under `TMPDIR` that it maps `MAP_PRIVATE`. Every page a proof writes is then a private copy, which counts in the footprint and never reaches the file. In the [parity test](#parity-test) its footprint came out between 18% below and 9% above normal mode's, and on Linux the free space under `TMPDIR` never fell. So the app proves in normal mode on every phone ([Proving](./README.md#proving)).

The framework and its symbols carry the Aztec major version, so a v7 build links beside this one. During a migration the app ships both and calls the one that matches the deployment. Each framework holds its own copy of barretenberg and exports nothing but its entry points, so the symbols of two copies cannot collide. Static libraries cannot do this: two copies of barretenberg in one binary define the same symbols. The copies do share `TMPDIR`, where low memory mode names its files by process, so the app proves with one version at a time.

The wrapper (`src/zkm_prover.cpp`) holds no proving logic of its own. Its first function sets barretenberg's `slow_low_memory` flag, as `bb prove --slow_low_memory` does, and calls three functions of barretenberg's C++ API: `srs::init_net_crs_factory`, `ChonkAPI::prove` and `ChonkAPI::proof_stats`. The last two are what `bb prove --scheme chonk` and `bb proof_stats --scheme chonk` run. The streamed functions run barretenberg's `bbapi` commands `ChonkStart`, `ChonkLoad`, `ChonkAccumulate` and `ChonkProve` one circuit at a time.

## What the Android app gets

`pnpm --filter @obsidion/mobile-prover build:android v6` writes one shared library per ABI, for Android 9 (API 28) and later:

- `packages/mobile-prover/dist/android/arm64-v8a/libzkm_prover_v6.so`, 32 MB, for phones;
- `packages/mobile-prover/dist/android/x86_64/libzkm_prover_v6.so`, 37 MB, for the x86_64 emulator.

`dist/ZkmProverV6.android.json` records each library's sha256 and size, its minimum API level, the libraries it needs, and the NDK version. Each library keeps its symbol table, about 6 MB, so a native crash can be symbolized. The app's packaging may strip it.

Each library exports four symbols and nothing else:

```c
int zkm_prove_v6(const char* inputs_path, const char* out_dir, const char* crs_dir,
                 int low_memory, char* err, int err_len);
jstring Java_money_zk_walletengine_ZkmProverV6_prove(JNIEnv* env, jclass prover, jstring inputs_path,
                                                     jstring out_dir, jstring crs_dir, jboolean low_memory);
jstring Java_money_zk_walletengine_ZkmProverV6_step(JNIEnv* env, jclass prover, jstring step_path,
                                                    jstring crs_dir, jboolean first);
jstring Java_money_zk_walletengine_ZkmProverV6_finish(JNIEnv* env, jclass prover, jstring out_dir);
```

The first is the iOS function of the same name, built from the same `src/zkm_prover.cpp`, which the [parity test](#parity-test) calls. The other three are the JNI entries for this Kotlin declaration. `src/zkm_prover_jni.cpp` implements each by calling the C function that iOS calls, so both platforms prove through the same functions.

```kotlin
package money.zk.walletengine

object ZkmProverV6 {
    @JvmStatic external fun prove(inputsPath: String, outDir: String, crsDir: String, lowMemory: Boolean): String?
    @JvmStatic external fun step(stepPath: String, crsDir: String, first: Boolean): String?
    @JvmStatic external fun finish(outDir: String): String?
}
```

Each returns null once its work is done, and the reason otherwise. Their arguments mean what the C header says. The app loads the library with `System.loadLibrary("zkm_prover_v6")` and calls each on a thread with an 8 MB stack. The library and the JNI class carry the Aztec major version, as the framework does, so a v7 library can load beside this one.

Four facts shape the app's side.

- **The library holds its own libc++, and it is Zig's.** Barretenberg's Android presets compile with Zig, against Zig's libc++ headers: LLVM 20's, in the namespace `std::__1`. The NDK's `c++_static` is another libc++, LLVM 21's in `std::__ndk1`, so the compiled objects cannot link against it. Zig links each library instead, with its own libc++ inside, and a version script makes every symbol but the entry points local, libc++'s with them. So the app ships no `libc++_shared.so` for the prover, and nothing in the library can collide with React Native's libc++.
- **The allocator is the system's.** Barretenberg 6.0.0 replaces `operator new` only in its Tracy memory profiler (`common/tracy_mem`), which only the `bb` executables link, and only when `TRACY_MEMORY` is set. So each library allocates with bionic's `malloc`, as the framework does with Apple's, and frees what it allocates itself: the entry points pass no object across.
- **Low memory mode creates its files under `TMPDIR`.** Android sets `TMPDIR` to the app's cache folder from Android 13 only. Without it, the library's libc++ falls back to `/data/local/tmp`, which an app cannot write, and barretenberg 6.0.0 then allocates each polynomial in memory, as normal mode does. The app sets `TMPDIR` to its cache folder, with `Os.setenv`, before its first low memory proof. No device has shown either behavior: they come from Android's, libc++'s and barretenberg's sources.
- **Thread-local storage is emulated, with the NDK's code.** At API 28 every access to a thread-local variable calls `__emutls_get_address`. Each library takes that function from the NDK's compiler-rt and not from Zig's, whose version gives some threads a garbage address ([why](#android-build)). Barretenberg reads thread-local variables in its thread pool and its random engine, not in its arithmetic. No device measured the cost.

## Streamed proofs

The PXE makes a transaction's steps one circuit at a time. A streamed proof sends each step to the prover as the PXE makes it, so the prover works while the PXE makes the next step. The page streams only to a handler whose `streams` flag is true. The app sets the flag in normal memory mode only. The PXE asks for a stream only when its `streamChonkSteps` config is true (`PXE_STREAM_CHONK_STEPS`, from the PXE patch). It is false by default, so the web wallet never streams. The app's `boot.ts` sets it to true.

- `zkm_stream_step_v6` with `first` set starts a proof and drops any open one. Each call adds one step, as `serializePrivateExecutionSteps` writes a list of one.
- `zkm_stream_finish_v6` proves the steps and writes the proof as `zkm_prove_v6` does.
- Chonk accumulates a circuit only once it knows the next circuit's kind. So the wrapper holds each step until the next one arrives, and the finish accumulates the last.
- Chonk takes the list of kinds when the proof starts, and a stream learns the kinds only as it goes. So the wrapper starts with 64 placeholder kinds, an app first and the hiding kernel last, and writes each later kind before Chonk reads it. The first kind stays the app placeholder, and barretenberg refuses a first step of another kind. A transaction with more than 63 circuits fails.
- Chonk keeps the kinds in two private members, `ChonkStepProcessor::ivc` and `Chonk::circuit_kinds`. The wrapper reaches them through explicit template instantiation. A new pin must still have both members.
- A failed step ends the streamed proof. When a step or the finish fails, the page proves every step in one go with `zkm_prove_v6`.
- One lock covers all three functions, so the library proves one proof at a time. A streamed proof that never finishes keeps its memory until the next first step.

## The Metal test pin

`pins/v6-metal.json` is a test pin, not a release pin. Its iOS prover gives the GPU a share of each commitment, through Apple's Metal. `pnpm --filter @obsidion/mobile-prover build:xcframework v6-metal` builds it as `ZkmProverV6.xcframework`, so `pnpm prover:sync` puts it in the app in place of the release build.

A Chonk proof commits to its polynomials with multi-scalar multiplications (MSMs) over the CRS. On the M5 Pro they take about a third of a native proof. So a free MSM would make a proof at most 1.5 times as fast.

The pin's barretenberg is the v6.0.0 release plus one commit, `0216787414` on the branch `nc/bb-metal-msm-seam` of the fork `Cheetah0x/aztec-packages`. That commit adds `set_bn254_msm_offload` to barretenberg's MSM facade. Code outside barretenberg installs an offload through it. The offload then sums the leading scalars of each BN254 commitment MSM while barretenberg's CPU MSM sums the rest. Without an installed offload, barretenberg behaves as before. The `metal` flag in the pin makes the build compile and link `src/metal/`:

- `msm_kernels.inc` holds the Metal kernels: a Pippenger MSM with signed windows of 11 to 13 bits and buckets in XYZZ coordinates.
- `metal_msm.mm` is the Objective-C++ host. It compiles the kernels on a background queue when a proof starts, keeps the CRS points on the GPU, and runs each call's MSMs in one command buffer. Its interface, `metal_msm.h`, is plain C, because Zig compiles barretenberg against another libc++.
- `metal_offload.cpp` connects the host to the seam. It picks each MSM's share and turns the GPU's window sums into a barretenberg point.

The GPU takes an MSM only when it has at least 2^14 points, the kernels have compiled, and most of 32 sampled scalars are nonzero, at least 128 bits long and distinct. The CPU MSM is far faster than the GPU on zeros, small values and repeated values. The GPU's share starts at one half. After each call it moves toward the share at which the GPU and the CPU would have finished together, so it fits each phone's GPU and CPU. The offload times the GPU by when its result arrives, because the simulator's GPU clock reads far too short. Low memory mode leaves the GPU off, because the GPU copies each share's scalars.

`ZKM_METAL_MSM_SHARE` fixes the share, and 0 turns the GPU off. `ZKM_METAL_MSM_LOG=1` prints each offloaded call's times.

### What the Metal pin measured

The Mac results are from the M5 Pro Mac mini of the [parity test](#parity-test), on 2026-12-15, while other builds loaded the machine.

`test/metal_msm_bench.sh` checks the kernels alone against barretenberg's CPU MSM, on the first points of the CRS. Every result matched for random, 20-bit, zero-heavy and 0/1 scalars, from 2^12 to 2^18 points. For random scalars, the median of 7 runs was:

| Points | CPU     | GPU     | GPU and CPU together, best share |
| ------ | ------- | ------- | -------------------------------- |
| 2^16   | 15.5 ms | 7.0 ms  | 5.5 ms (70%)                     |
| 2^17   | 22.7 ms | 12.1 ms | 10.8 ms (60%)                    |
| 2^18   | 41.9 ms | 22.1 ms | 17.1 ms (70%)                    |

On 0/1 scalars of 2^16 points, the GPU took 24.8 ms and the CPU 0.8 ms. That is why the offload samples the scalars.

The parity test with this pin proved and verified all 11 transactions, with the GPU on and with it off. In one transaction, `ecdsar1+transfer_1_recursions+private_fpc`, the GPU took a share of 21 MSMs. Each table row is the median of five alternating runs of one build:

| Transaction                                    | GPU off | GPU on |
| ---------------------------------------------- | ------- | ------ |
| `ecdsar1+transfer_1_recursions+private_fpc`    | 1.91 s  | 1.76 s |
| `ecdsar1+storage_proof_7_layers+sponsored_fpc` | 4.51 s  | 4.52 s |

An earlier build, which timed the GPU by its own clock, measured 1.78 s against 1.70 s and 4.56 s against 4.32 s. So on the Mac the GPU takes 0 to 8% off a proof.

`test:parity v6-metal --simulator` proved and verified both transactions in the iOS simulator with the GPU on. The simulator runs the Mac's CPU and GPU, so its times say nothing about a phone.

On 2026-12-15 an iPhone 17 Pro with iOS 27.2.1 proved the same two transactions with this framework, in a throwaway app that called `zkm_prove_v6`. Each launch proved each transaction once to warm up and then three more times. Six launches alternated between the GPU off and on, so each row is the median of nine proofs. All 48 proofs passed barretenberg's own verification. The phone's thermal state stayed nominal, except for the last launch, with the GPU on, which reached fair.

| Transaction | GPU off | GPU on |
| --- | --- | --- |
| `ecdsar1+transfer_1_recursions+private_fpc` | 4.42 s | 3.85 s |
| `ecdsar1+storage_proof_7_layers+sponsored_fpc` | 10.21 s | 8.87 s |

On the phone the GPU takes 13% off each proof. The fastest proof with the GPU off was slower than the slowest with it on. The GPU's share settled near 0.7, as on the Mac. The phone gains more than the Mac, because its CPU is slower next to its GPU.

Two limits keep the gain small. Only part of a proof's MSM time is in full-width scalars, the ones the GPU sums faster. The CPU MSM also runs about a quarter slower per point while the GPU works. The kernels' compile takes about 60 ms, or 200 ms on a cold shader cache, and it runs beside the proof.

### What the Metal pin lacks

- The seam is not upstream. It lives on the fork `Cheetah0x/aztec-packages` and is in no pull request to `AztecProtocol/aztec-packages`, so no Aztec release has it.
- One phone, an iPhone 17 Pro, has run the Metal prover, on upstream's benchmark transactions only. The gain on other phones and on the wallet's own transactions is not known.
- The GPU sums each bucket's segments with one thread, so repeated values are slow there. The offload avoids them instead of making them fast.

## The pin

`pins/v6.json` pins barretenberg to the `v6.0.0` release of `AztecProtocol/aztec-packages`. The tag names commit `0219f11d8133970df3974fe5ae65e006bf8c193a` directly, which `git ls-remote https://github.com/AztecProtocol/aztec-packages.git refs/tags/v6.0.0` prints. It is the release whose `bb` the parity test verifies with and whose packages the wallet runs. The build takes the commit as it is, with no patch.

Until 2026-11-27 the pin was commit `485c05775b718a14ee62761db1d3ead5b483065a`, the head of an upstream stack that has not merged: [#25731](https://github.com/AztecProtocol/aztec-packages/pull/25731), "chore(bb): footprint reduction", [#25732](https://github.com/AztecProtocol/aztec-packages/pull/25732), "chore(bb): low memory mode", and [#25733](https://github.com/AztecProtocol/aztec-packages/pull/25733), its tests, whose last commit fixed an allocation failure on Apple. That pin's low memory mode cut a proof's footprint seven to eleven times, and the app took it on phones that report under 3 GiB of memory. Théo moved the pin back to the release because zk.money's prototype keyboard app, a separate project that sends payments from the phone's keyboard, won't ship inside this app for now (MOB-14). The release's low memory mode lowers nothing, so every phone proves in normal mode.

### What normal mode asks of a phone

A phone now needs the memory that a normal proof takes. iOS ends an app whose footprint passes a limit that it sets per device and does not publish. Crash tests with Split's `iOSMemoryBudgetTest`, collected in [an answer on Stack Overflow](https://stackoverflow.com/questions/5887248/ios-app-maximum-memory-budget), put it at 1,792 MB on an iPhone XR (3 GB, iOS 12.1), 2,040 MB on an iPhone XS (4 GB, iOS 12.1) and 2,068 MB on an iPhone 11 (4 GB, iOS 13.1.3). The iPhone XR and the second iPhone SE, with 3 GB each, have the least memory of the phones that run iOS 18.4, the app's minimum.

The largest footprint measured is 933 MB, for `ecdsar1+storage_proof_7_layers+sponsored_fpc` in the [parity test](#parity-test) on a Mac. In the app, in the simulator, the same transaction peaked at 621 MB, the whole app included. Both are about half the iPhone XR's limit or less. The web view's PXE runs in WebKit's own process, which iOS limits apart from the app. No phone with 3 GB has run a proof, and the limits come from older iOS versions, so the margin is an estimate.

Android sets no fixed limit on an app's native memory. Its low memory killer ends processes by priority when the phone runs short, and the foreground app goes last. In the app on an arm64 emulator, the process's peak resident size over the same three transactions was 985 MB, the whole app included ([What is missing](#what-is-missing)).

## Build

The build needs an Apple silicon Mac with Xcode, Node and pnpm. The package has no dependencies, so the build runs in a checkout with nothing installed. It fetches everything else into `~/.cache/obsidion-wallet/mobile-prover` (`OBSIDION_BUILD_CACHE` moves the cache root) and checks each download against the sha256 in the pin.

```sh
pnpm --filter @obsidion/mobile-prover build:xcframework v6
```

The script does four things.

1. It fetches Zig 0.15.1, CMake 3.31.12 and Ninja 1.13.2. Barretenberg cross-compiles with Zig, and 0.15.1 is the version of upstream's build image.
2. It checks out the pinned commit, limited to the folders barretenberg builds from, and refuses a checkout that has local changes. It does not check the files that git ignores there: the build folders and the headers barretenberg's build generates.
3. It builds two targets with barretenberg's own CMake presets, `arm64-ios` and `arm64-ios-sim`. `bb-external` is the static library that upstream releases for other languages to link. `api_objects` adds `ChonkAPI`.
4. It compiles the wrapper, links each slice with only the entry points exported, wraps each as a framework with the privacy manifest in `src/PrivacyInfo.xcprivacy`, and joins the two with `xcodebuild -create-xcframework`. It refuses a slice that imports a C function of one of Apple's required-reason API categories, such as `stat`, when the manifest does not declare that category ([The production build's settings](./README.md#the-production-builds-settings)).

A first build takes about 4 minutes on an M5 Pro and leaves 1.4 GB in the cache. Later builds reuse it. One build at a time may use a cache: nothing locks it. `dist/ZkmProverV6.json` records each slice's sha256 and the Xcode version.

The build departs from upstream's release build in four places. Each goes when upstream changes what forces it. No upstream issue asks for these changes yet.

| Departure | Why | Goes when |
| --- | --- | --- |
| A link to Xcode's SDK at `ios-sdk/` inside the source. | The iOS presets read the SDK's headers from there, and upstream's CI downloads them. | The presets take the SDK's path as a setting. |
| A `clang-format-20` on `PATH` that runs Xcode's `clang-format`. | Barretenberg's constants step formats its header with a tool of that name, and fails without it. | The constants step skips formatting when the tool is missing. |
| `api_objects` is built and linked beside `bb-external`. | `ChonkAPI` belongs to the `bb` command line, and `bb-external` leaves it out. | `bb-external` holds `ChonkAPI`. |
| Xcode compiles libdeflate. | `bb-external` does not hold libdeflate, which unpacks the steps, and Zig fails on it for the simulator. | `bb-external` holds libdeflate. |

The slices' minimum is iOS 18.4, which the pin sets as `minimumIos`. Barretenberg's presets compile for iOS 16.3. But Zig compiles against its own libc++ headers, which assume the libc++ of their own release whatever the minimum, and Xcode's linker accepts any symbol of the current SDK. So each slice imports the destructor, the vtable and the typeinfo of `std::bad_function_call` from the system's libc++, which has them from iOS 18.4. Below that, the slice would not load. The build fails when a slice imports a libc++ feature that the SDK's `__configuration/availability.h` dates after the slice's minimum. In a build that was not kept, defining that destructor in the wrapper removed the three imports and passed the check at iOS 16.3. No iOS 16 or 17 system was there to load the result.

The pin fixes barretenberg's source and its compiler. Two things stay open. Barretenberg's build fetches libdeflate and cpp-httplib by tag, as upstream's release build does. Xcode supplies the linker, the SDK and libdeflate's compiler. On one machine with Xcode 27.2, rebuilding barretenberg from an empty cache gave byte-identical slices. So did two runs of the release workflow on GitHub's `xcode-27` runners, with Xcode 27.2 (27B52), on 2026-11-19. An M1 Max with Xcode 26.4.1 built slices of the same size with other bytes, so two machines with different Xcodes do not build the same framework. All of these builds were of the earlier pin, `485c05775b`. At `v6.0.0` one build has run, on an M5 Pro Mac mini with Xcode 27.2 (27B52), and took 4 minutes.

## Android build

The Android build needs Linux on x86_64 with Node, pnpm, git, curl, tar, xz and unzip. It fetches everything else into the same cache as the iOS build and checks each download against the sha256 in the pin.

```sh
pnpm --filter @obsidion/mobile-prover build:android v6
```

The script does four things.

1. It fetches Zig 0.15.1, CMake 3.31.12 and Ninja 1.13.2 for Linux, and NDK r30 (30.0.16248370), the latest stable NDK on 2026-11-16. The pin keeps each host's tools under its own key, `darwin-arm64` or `linux-x64`, and the NDK under `ndk.linux-x64`.
2. It checks out the pinned commit as the iOS build does.
3. It builds three targets with barretenberg's `arm64-android` and `x86_64-android` presets, at API 28: `bb-external`, `api_objects` and `libdeflate_static`.
4. It compiles the wrapper and the JNI entry with the command barretenberg's build uses for its own Chonk API file. Zig links each library against the NDK's API 28 stubs with `--no-undefined`, so a symbol that Android 9 lacks fails the link. The link takes `__emutls_get_address` from the NDK's `emutls.c.o`, ahead of Zig's compiler-rt. Then the NDK's `llvm-nm` and `llvm-readelf` check each library. The build fails when a library exports anything but its entry points, needs a library other than `libc.so`, `libm.so`, `libdl.so`, `liblog.so` and `libandroid.so`, has a load segment that is not aligned to 16 KB, has text relocations, or has an ELF TLS segment while its minimum is below API 29.

Both libraries need `libc.so` and `libdl.so` and nothing else. Each aligns its four load segments to 16 KB, which Google Play requires for Android 15's 16 KB pages, and carries the NDK's note that names API 28.

A first build from an empty cache took 13.5 minutes on an 8-core AMD EPYC cloud machine with 31 GB, downloads included. It left 3.4 GB in the cache, 2.3 GB of it the NDK, and 123 MB in Zig's own cache (`~/.cache/zig`), which holds the libc++ that Zig compiles for each target. Later builds reuse both. A second build from an empty cache on the same machine gave byte-identical libraries, before the link took the NDK's `emutls.c.o`. Since then two links of the `x86_64` library have given the same bytes, but no build from an empty cache has run. The release workflow builds them on GitHub's standard Linux runner. There, two builds from an empty cache on 2026-11-19 took 82 and 46 minutes and gave byte-identical libraries. The workflow keeps them in GitHub's cache for later runs with the same inputs. Nothing has compared the runner's libraries with the 8-core machine's. All of these builds were of the earlier pin. At `v6.0.0` one build has run, on a 4-core AMD EPYC cloud machine with 15 GB, and took 18.6 minutes.

The `x86_64` library runs on any x86-64 processor. Its preset names no CPU, so the library has none of barretenberg's x86-64 assembly, which needs BMI2 and ADX: it holds no `mulx` or `adcx` instruction. Its only code beyond baseline x86-64 is libdeflate's CRC32, which checks the processor before it runs. On a 4-core AMD EPYC cloud machine, the release's `bb`, which has that assembly (2.9 million `mulx`, `adcx` and `adox` instructions), and the Linux library of the parity test, which has the same baseline code as the `x86_64` library, each proved `ecdsar1+transfer_0_recursions+sponsored_fpc` in 3.9 to 4.2 s. So on that transaction the assembly's absence did not show.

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

These results are from one run on an Apple M5 Pro Mac mini (15 cores, 64 GB) with macOS 27.2, on 2026-11-27. The footprint is the number iOS limits an app by. Each run also writes its results to `build/v6/parity/<slice>/parity.json`.

| Transaction | Hiding kernel | Normal: time | footprint | resident | Low memory: time | footprint | resident |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `deploy_ecdsar1+sponsored_fpc` | to rollup | 1.2 s | 483 MB | 640 MB | 1.5 s | 476 MB | 557 MB |
| `deploy_schnorr+sponsored_fpc` | to rollup | 1.1 s | 512 MB | 636 MB | 1.4 s | 438 MB | 549 MB |
| `ecdsar1+amm_add_liquidity_1_recursions+sponsored_fpc` | to public | 1.7 s | 421 MB | 661 MB | 2.3 s | 425 MB | 576 MB |
| `ecdsar1+deploy_tokenContract_with_registration+sponsored_fpc` | to public | 1.3 s | 475 MB | 616 MB | 1.7 s | 474 MB | 537 MB |
| `ecdsar1+storage_proof_7_layers+sponsored_fpc` | to public | 4.0 s | 933 MB | 1169 MB | 4.7 s | 927 MB | 1101 MB |
| `ecdsar1+token_bridge_claim_private+sponsored_fpc` | to public | 1.2 s | 497 MB | 652 MB | 1.6 s | 479 MB | 557 MB |
| `ecdsar1+transfer_0_recursions+private_fpc` | to public | 1.5 s | 425 MB | 664 MB | 2.0 s | 420 MB | 568 MB |
| `ecdsar1+transfer_0_recursions+sponsored_fpc` | to rollup | 1.0 s | 371 MB | 526 MB | 1.4 s | 405 MB | 485 MB |
| `ecdsar1+transfer_1_recursions+private_fpc` | to public | 1.6 s | 424 MB | 661 MB | 2.3 s | 421 MB | 571 MB |
| `ecdsar1+transfer_1_recursions+sponsored_fpc` | to rollup | 1.1 s | 433 MB | 586 MB | 1.5 s | 437 MB | 512 MB |
| `schnorr+deploy_tokenContract_with_registration+sponsored_fpc` | to public | 1.3 s | 590 MB | 646 MB | 1.7 s | 483 MB | 551 MB |

Each proof ran in its own process, after an unmeasured run of the same proof that filled the CRS folder. Low memory mode's footprint came out between 18% below normal mode's and 9% above it, and it took 17 to 42% longer. The earlier pin, `485c05775b`, measured 422 to 854 MB in normal mode and 45 to 116 MB in low memory mode, on an M5 Pro on 2026-11-12. The simulator run, on iOS 27.2, verified all 22 proofs.

The framework has also proved in the app. On 2026-11-27 a Release staging build on an iPhone 16 Pro simulator with iOS 27.2 proved three transactions through its handler, each twice, in a fresh process with an empty CRS folder, so each first proof includes its download. `footprint` sampled the app every 100 ms. The `bb` of the v6.0.0 release verified all 12 proofs, and each compressed form matched. The earlier pin's framework ran the same way, in the same build.

| Transaction | This pin: first, second proof | peak footprint | Earlier pin: first, second proof | peak footprint |
| --- | --- | --- | --- | --- |
| `ecdsar1+transfer_0_recursions+sponsored_fpc` | 1.78 s, 1.14 s | 164 MB | 1.61 s, 1.08 s | 164 MB |
| `ecdsar1+transfer_1_recursions+private_fpc` | 2.40 s, 1.85 s | 205 MB | 2.25 s, 1.72 s | 191 MB |
| `ecdsar1+storage_proof_7_layers+sponsored_fpc` | 5.51 s, 4.49 s | 621 MB | 5.26 s, 4.28 s | 622 MB |

Both pins proved in normal mode, which the app takes on every phone at this pin and took on a Mac's simulator at the earlier one. The app's peak sits below the Mac test's footprint for the same transaction, as Linux's anonymous peak does. Nobody has looked into why.

The inputs are upstream's benchmark transactions. Their hiding kernels are the published v6.0.0 ones, but they use upstream's test accounts, not the wallet's passkey account. A transaction captured from the mobile app's web view would test the wallet's own circuits.

## Android parity test

```sh
pnpm --filter @obsidion/mobile-prover test:parity v6 --android
```

The test runs on Linux x86_64 and needs no phone. It links a library for Linux as the Android build links one: the same two sources, the same barretenberg targets and flags, Zig and the same version script, with barretenberg's `amd64-linux` preset, the Android presets' `BB_LITE` and no AVM transpiler. It proves the 11 transactions in normal and in low memory mode and checks the same four things as the iOS test, with the `bb` of the v6.0.0 release for Linux (`barretenberg-amd64-linux.tar.gz`) as the verifier. Then it checks the libraries that `build:android` wrote: each one's sha256 against the build's record, and the build's own checks of its exports, the libraries it needs and its alignment.

The Linux library is not an Android one. It runs on glibc, not bionic, and with native thread-local storage, so the test cannot catch a fault in emulated thread-local storage. It passed while the Android libraries still had Zig's `__emutls_get_address`, which crashed on Android. It shares the rest: the compiler, the sources, the flags and the baseline x86-64 code of the `x86_64` library.

`test/measure.c` launches each proof and reports its wall time, its CPU time, its peak resident size, its peak anonymous resident size, and the most that the free space of `TMPDIR`'s disk fell. The kernel keeps the peak of the first size only, so the other two are sampled every millisecond. The anonymous size is Linux's nearest number to iOS's footprint. The test points `TMPDIR` at a folder on the machine's disk, as an app points it at its cache folder.

These results are from one run on a 4-core AMD EPYC cloud machine with 15 GB, Ubuntu 24.04 and Linux 6.1, on 2026-11-27. Each run also writes its results to `build/v6/parity/linux-x64/parity.json`.

| Transaction | Hiding kernel | Normal: time | anonymous | resident | Low memory: time | anonymous | resident |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `deploy_ecdsar1+sponsored_fpc` | to rollup | 4.9 s | 237 MB | 250 MB | 5.2 s | 328 MB | 344 MB |
| `deploy_schnorr+sponsored_fpc` | to rollup | 4.3 s | 221 MB | 236 MB | 4.9 s | 324 MB | 339 MB |
| `ecdsar1+amm_add_liquidity_1_recursions+sponsored_fpc` | to public | 8.9 s | 237 MB | 251 MB | 9.6 s | 347 MB | 364 MB |
| `ecdsar1+deploy_tokenContract_with_registration+sponsored_fpc` | to public | 6.7 s | 229 MB | 245 MB | 7.6 s | 335 MB | 352 MB |
| `ecdsar1+storage_proof_7_layers+sponsored_fpc` | to public | 18.4 s | 674 MB | 688 MB | 20.3 s | 678 MB | 692 MB |
| `ecdsar1+token_bridge_claim_private+sponsored_fpc` | to public | 6.3 s | 228 MB | 245 MB | 6.9 s | 333 MB | 349 MB |
| `ecdsar1+transfer_0_recursions+private_fpc` | to public | 8.4 s | 238 MB | 253 MB | 9.0 s | 347 MB | 364 MB |
| `ecdsar1+transfer_0_recursions+sponsored_fpc` | to rollup | 5.4 s | 220 MB | 236 MB | 6.1 s | 297 MB | 314 MB |
| `ecdsar1+transfer_1_recursions+private_fpc` | to public | 7.8 s | 229 MB | 245 MB | 8.1 s | 340 MB | 357 MB |
| `ecdsar1+transfer_1_recursions+sponsored_fpc` | to rollup | 5.9 s | 221 MB | 237 MB | 6.4 s | 333 MB | 349 MB |
| `schnorr+deploy_tokenContract_with_registration+sponsored_fpc` | to public | 6.1 s | 231 MB | 245 MB | 7.2 s | 344 MB | 359 MB |

The `bb` of the v6.0.0 release for Linux verified all 22 proofs, rejected each with one bit flipped, and compressed each to the same bytes as the library. Both Android libraries passed the build's checks again.

Neither mode wrote to disk: the free space under `TMPDIR` never fell, because barretenberg 6.0.0 maps its files privately. Low memory mode's anonymous peak, 297 to 678 MB, was above normal mode's, 220 to 674 MB. Normal mode's peak here is between half and three quarters of the Mac's footprint. Nobody has looked into why.

Each proof ran in its own process, after an unmeasured run of the same proof that filled the CRS folder. A proof used about three of the machine's four cores on average. The app has proved on an arm64 emulator ([What is missing](#what-is-missing)).

## Move to a new Aztec version

A new version is a new pin, built beside the old one.

1. Copy `pins/v6.json` to `pins/v7.json`. The file name is the pin's name. The framework and the symbol take their names from the major of `aztecVersion`: `ZkmProverV7` and `zkm_prove_v7`.
2. Set `aztecVersion`. Set `barretenberg.tag` to the release's tag and `barretenberg.commit` to the commit it names: `git ls-remote https://github.com/AztecProtocol/aztec-packages.git 'refs/tags/v7.0.0*'`. An annotated tag also prints a `^{}` line, and that line's commit is the one to pin.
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
- The device slice of this pin has run on no iPhone. The earlier pin's ran in the app on an iPhone 16 Pro with 8 GB from 2026-11-15, where a proof took about 4 seconds by the app's file dates. No phone with 3 GB has run either pin in normal mode, the one mode a release build takes now ([what normal mode asks of a phone](#what-normal-mode-asks-of-a-phone)).
- The `arm64-v8a` library of this pin has run on no phone, only in the app on an arm64 emulator: Android 37.2 (`google_apis_ps16k`, 16 KB pages) with 8 cores and 8 GB, on the M5 Pro Mac mini, on 2026-11-27. A Release staging build proved the three transactions of the in-app iOS test twice each, through its handler and in normal mode. `ecdsar1+transfer_0_recursions+sponsored_fpc` took 3.28 s with the 16 MiB CRS download and 1.97 s without, `ecdsar1+transfer_1_recursions+private_fpc` 3.05 and 3.11 s, and `ecdsar1+storage_proof_7_layers+sponsored_fpc` 8.16 s with a 36.6 MB download and 6.52 s without. The process's peak resident size was 985 MB. The `bb` of the v6.0.0 release verified all six proofs, and each compressed form matched. The earlier pin's library, in the same build, took 1 to 5% less time and peaked at 971 MB.
- The earlier pin's `arm64-v8a` library ran on one phone, Théo's Pixel 7a with Android 16. There the app proved staging payments through its handler, in normal memory mode: in 12.49 seconds on 2026-11-17 and in 10.98 seconds on 2026-11-18, each with the 16 MiB CRS download. The payments went through, so the network accepted their proofs ([the Android app](./android.md#what-was-measured)). Low memory mode has not run on a phone.
- The `x86_64` library of this pin has run on no emulator. The earlier pin's did: on 2026-11-16 a probe app with a minimum of API 28 loaded the `x86_64` library with `System.loadLibrary` on the cloud Pixel 7 image: Android 14 (API 34), `sdk_gphone64_x86_64`, 6 cores and 8 GB. On a thread with an 8 MB stack, in one process, with `TMPDIR` set to the app's cache folder and an empty CRS folder, it proved `ecdsar1+transfer_0_recursions+sponsored_fpc` in normal mode and then in low memory mode. The normal proof took 7586 ms, which includes the download of the 16 MiB CRS. The low memory proof took 4497 ms. The `bb` of the v6.0.0 release for Linux verified both proofs, rejected each with one bit flipped, and compressed each to the same bytes as the library. Neither library has run on an Android older than 14, so Android 9, the minimum, is untested. The JNI entry's error results, for a missing file and a null path, have run only under Java 21 on Linux with `-Xcheck:jni`, with the parity test's library.
- The Android build runs on Linux x86_64 only. The pin has an NDK for `linux-x64` alone, and no Mac has tried Zig's Android link.
