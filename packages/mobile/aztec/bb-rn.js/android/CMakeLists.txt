project(BBRN LANGUAGES C CXX ASM)
cmake_minimum_required(VERSION 3.22.1)

set(PACKAGE_NAME BBRN)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# The shared Nitro HybridObject library. Sources shared with iOS live in ../cpp.
add_library(
  ${PACKAGE_NAME}
  SHARED
  src/main/cpp/cpp-adapter.cpp
  src/main/cpp/bionic-compat.c
  src/main/cpp/libcxx-compat-thunks.S
  ../cpp/HybridBBRN.cpp
)

# Nitrogen-generated sources, headers, and Nitro/RN/fbjni linkage
include(${CMAKE_SOURCE_DIR}/../nitrogen/generated/android/BBRN+autolinking.cmake)

target_include_directories(
  ${PACKAGE_NAME}
  PRIVATE
  "../cpp"
  "../native/Rust/include"
)

# Prebuilt Rust static library (bundles Barretenberg C++ + libdeflate).
# Built by native/Scripts/build-android.sh into native/Android/libs/<abi>/.
add_library(bbrn_rust STATIC IMPORTED)
set_target_properties(
  bbrn_rust
  PROPERTIES
  IMPORTED_LOCATION
  ${CMAKE_SOURCE_DIR}/../native/Android/libs/${ANDROID_ABI}/libbbrn.a
)

find_library(LOG_LIB log)

target_link_libraries(
  ${PACKAGE_NAME}
  bbrn_rust
  ${LOG_LIB}
)

# The prebuilt Barretenberg archive (libbb-external.a, baked into libbbrn.a)
# is built by aztec-packages with zig cc, so its C++ symbols live in the
# standard LLVM libc++ inline namespace (std::__1). The NDK's libc++ uses
# std::__ndk1 and can never satisfy them. We therefore link a zig-built
# static libc++/libc++abi for aarch64-linux-android (produced by
# native/Scripts/build-android.sh) purely to serve the Barretenberg objects.
# The two libc++ copies use different inline namespaces, so they coexist in
# this .so without symbol collisions, and ANDROID_STL stays c++_shared for
# the JSI/Nitro surface (required by ReactAndroid's prefab STL check).
add_library(cxx_zig STATIC IMPORTED)
set_target_properties(cxx_zig PROPERTIES IMPORTED_LOCATION
  ${CMAKE_SOURCE_DIR}/../native/Android/libs/${ANDROID_ABI}/libcxx_zig.a)
add_library(cxxabi_zig STATIC IMPORTED)
set_target_properties(cxxabi_zig PROPERTIES IMPORTED_LOCATION
  ${CMAKE_SOURCE_DIR}/../native/Android/libs/${ANDROID_ABI}/libcxxabi_zig.a)
target_link_libraries(${PACKAGE_NAME} cxx_zig cxxabi_zig)
