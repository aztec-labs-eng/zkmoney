project(ACVMRN)
cmake_minimum_required(VERSION 3.22.1)

set(PACKAGE_NAME acvmrn_jsi)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_library(
  ${PACKAGE_NAME}
  SHARED
  src/main/cpp/acvmrn-adapter.cpp
  ../cpp/ACVMRNBindings.cpp
)

target_include_directories(
  ${PACKAGE_NAME}
  PRIVATE
  "../cpp"
  "../native/rust/include"
)

# Prebuilt Rust static library, built by Scripts/build-android.sh
add_library(acvmrn_rust STATIC IMPORTED)
set_target_properties(
  acvmrn_rust
  PROPERTIES
  IMPORTED_LOCATION
  ${CMAKE_SOURCE_DIR}/../native/Android/libs/${ANDROID_ABI}/libacvmrn.a
)

find_package(fbjni REQUIRED CONFIG)
find_package(ReactAndroid REQUIRED CONFIG)

find_library(LOG_LIB log)

target_link_libraries(
  ${PACKAGE_NAME}
  acvmrn_rust
  fbjni::fbjni
  ReactAndroid::jsi
  ReactAndroid::reactnative
  ${LOG_LIB}
)
