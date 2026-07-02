project(SecureKeys)
cmake_minimum_required(VERSION 3.22.1)

set(PACKAGE_NAME securekeys_jsi)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_library(
  ${PACKAGE_NAME}
  SHARED
  src/main/cpp/securekeys-adapter.cpp
  src/main/cpp/SecureKeysBindings.cpp
)

target_include_directories(
  ${PACKAGE_NAME}
  PRIVATE
  "src/main/cpp"
)

find_package(fbjni REQUIRED CONFIG)
find_package(ReactAndroid REQUIRED CONFIG)

find_library(LOG_LIB log)

target_link_libraries(
  ${PACKAGE_NAME}
  fbjni::fbjni
  ReactAndroid::jsi
  ReactAndroid::reactnative
  ${LOG_LIB}
)
