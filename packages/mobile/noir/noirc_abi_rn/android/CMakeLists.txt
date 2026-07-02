project(NoircAbiRN)
cmake_minimum_required(VERSION 3.22.1)

set(PACKAGE_NAME noircabirn_jsi)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_library(
  ${PACKAGE_NAME}
  SHARED
  src/main/cpp/noircabirn-adapter.cpp
  ../cpp/NoircAbiRNBindings.cpp
)

target_include_directories(
  ${PACKAGE_NAME}
  PRIVATE
  "../cpp"
  "../native/rust/include"
)

# Prebuilt Rust static library, built by Scripts/build-android.sh
add_library(noircabirn_rust STATIC IMPORTED)
set_target_properties(
  noircabirn_rust
  PROPERTIES
  IMPORTED_LOCATION
  ${CMAKE_SOURCE_DIR}/../native/Android/libs/${ANDROID_ABI}/libnoirc_abi_rn.a
)

find_package(fbjni REQUIRED CONFIG)
find_package(ReactAndroid REQUIRED CONFIG)

find_library(LOG_LIB log)

target_link_libraries(
  ${PACKAGE_NAME}
  noircabirn_rust
  fbjni::fbjni
  ReactAndroid::jsi
  ReactAndroid::reactnative
  ${LOG_LIB}
)
