#!/bin/sh
# Builds and runs metal_msm_bench against a native macOS barretenberg build of the pinned commit.
#
# Usage: BB_BUILD=<barretenberg/cpp/build dir> test/metal_msm_bench.sh [log2 sizes...]
# Env:   BB_CRS  CRS folder with bn254_g1.dat (default ~/.bb-crs)
set -eu
here=$(cd "$(dirname "$0")" && pwd)
: "${BB_BUILD:?set BB_BUILD to a barretenberg/cpp build folder, e.g. cmake --preset default -B build-macos}"
cpp=$(cd "$BB_BUILD/.." && pwd)
out="$here/../build/metal-bench"
mkdir -p "$out"

xcrun clang++ -std=c++20 -O3 -DNDEBUG -fobjc-arc -c "$here/../src/metal/metal_msm.mm" -o "$out/metal_msm.o"
xcrun clang++ -std=gnu++20 -O3 -DNDEBUG -DDISABLE_ASM=1 -DMSGPACK_NO_BOOST -DMSGPACK_USE_STD_VARIANT_ADAPTOR -DNO_PAR_ALGOS \
  -I"$cpp/src" -I"$BB_BUILD/_deps/msgpack-c/src/msgpack-c/include" -I"$BB_BUILD/_deps/tracy-src/public" \
  -c "$here/metal_msm_bench.cpp" -o "$out/metal_msm_bench.o"
xcrun clang++ "$out/metal_msm_bench.o" "$out/metal_msm.o" "$BB_BUILD/lib/libbarretenberg.a" \
  "$BB_BUILD/lib/libenv.a" "$BB_BUILD/_deps/libdeflate-build/libdeflate.a" -framework Metal -framework Foundation -o "$out/metal_msm_bench"

exec "$out/metal_msm_bench" "${BB_CRS:-$HOME/.bb-crs}" "$@"
