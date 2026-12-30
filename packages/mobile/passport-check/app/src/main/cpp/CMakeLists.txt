cmake_minimum_required(VERSION 3.22.1)
project(quiet CXX)
add_library(quiet SHARED quiet.cpp)
target_link_libraries(quiet log)
