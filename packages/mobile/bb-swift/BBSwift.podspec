Pod::Spec.new do |s|
  s.name         = "BBSwift"
  s.version      = "0.1.0"
  s.summary      = "Swift bindings for the Barretenberg cryptographic library"
  s.homepage     = "https://github.com/zkpassport/aztec-packages"
  s.license      = { :type => "MIT" }
  s.authors      = { "Obsidion" => "dev@obsidion.xyz" }
  s.platforms    = { :ios => "15.1" }
  s.source       = { :path => "." }

  # Include both BBSwift and BBSwiftLib
  s.source_files = [
    "Swift/Sources/BBSwift/**/*.{swift,h,m}",
    "Swift/Sources/BBSwiftLib/**/*.{c,h,m}"
  ]
  s.public_header_files = "Swift/Sources/BBSwiftLib/include/*.h"
  s.requires_arc = true

  # Swift version
  s.swift_version = "6.0"
  
  # iOS deployment target
  s.ios.deployment_target = "15.1"
  
  # Preserve paths - tells CocoaPods to keep these files available for linking
  # s.preserve_paths = [
  #   "lib/libbbswift.a",
  #   "Rust/target/aarch64-apple-ios-sim/debug/build/bb_rs-dfc900be1f3fc4ac/out/build/lib/*.a",
  #   "Rust/target/aarch64-apple-ios-sim/debug/build/bb_rs-dfc900be1f3fc4ac/out/build/_deps/libdeflate-build/*.a"
  # ]
  s.preserve_paths = [
    "lib/libbbswift.a",
    "Rust/target/aarch64-apple-ios-sim/release/build/bb_rs-0179b590b7eacaba/out/build/lib/*.a",
    "Rust/target/aarch64-apple-ios-sim/release/build/bb_rs-0179b590b7eacaba/out/build/_deps/libdeflate-build/*.a"
  ]

  # Library search paths and linker flags
  # Note: -force_load is applied via Podfile post_install hook to ensure correct link order
  # s.xcconfig = {
  #   'LIBRARY_SEARCH_PATHS' => '"$(PODS_ROOT)/../../../bb-swift/lib" "$(PODS_ROOT)/../../../bb-swift/Rust/target/aarch64-apple-ios-sim/debug/build/bb_rs-dfc900be1f3fc4ac/out/build/lib" "$(PODS_ROOT)/../../../bb-swift/Rust/target/aarch64-apple-ios-sim/debug/build/bb_rs-dfc900be1f3fc4ac/out/build/_deps/libdeflate-build" "$(PODS_ROOT)/../../../bb-swift/Rust/target/aarch64-apple-ios-sim/debug/build/bb_rs-dfc900be1f3fc4ac/out/build/_deps/lmdb/src/lmdb_repo/libraries/liblmdb"',
  #   'OTHER_LDFLAGS' => '-lbarretenberg -lapi -lclient_ivc -lhonk -lultra_honk -lgoblin -lprotogalaxy -leccvm -ltranslator_vm -lcircuit_checker -lrelations -lsumcheck -lcommitment_schemes -ltranscript -ltrace_to_polynomials -lpolynomials -lecc -lnumeric -lsrs -ldsl -lenv -lcrypto_sha256 -lcrypto_pedersen_hash -lcrypto_pedersen_commitment -lcrypto_blake2s -lcrypto_blake3s -lcrypto_keccak -lcrypto_poseidon2 -lstdlib_circuit_builders -lstdlib_primitives -lstdlib_schnorr -lstdlib_aes128 -lstdlib_sha256 -lstdlib_blake2s -lstdlib_blake3s -lstdlib_keccak -lstdlib_pedersen_hash -lstdlib_pedersen_commitment -lstdlib_poseidon2 -lstdlib_transcript -lstdlib_honk_verifier -lstdlib_eccvm_verifier -lstdlib_goblin_verifier -lstdlib_merge_verifier -lstdlib_translator_vm_verifier -lstdlib_protogalaxy_verifier -lext_starknet_crypto_poseidon -lcommon -ldeflate -llmdb -lc++',
  #   'SWIFT_VERSION' => '6.0',
  #   'BBSWIFT_USE_LOCAL_BUILD' => '1'
  # }

  s.xcconfig = {
    'LIBRARY_SEARCH_PATHS' => '"$(PODS_ROOT)/../../../bb-swift/lib" "$(PODS_ROOT)/../../../bb-swift/Rust/target/aarch64-apple-ios-sim/release/build/bb_rs-0179b590b7eacaba/out/build/lib" "$(PODS_ROOT)/../../../bb-swift/Rust/target/aarch64-apple-ios-sim/release/build/bb_rs-0179b590b7eacaba/out/build/_deps/libdeflate-build" "$(PODS_ROOT)/../../../bb-swift/Rust/target/aarch64-apple-ios-sim/release/build/bb_rs-0179b590b7eacaba/out/build/_deps/lmdb/src/lmdb_repo/libraries/liblmdb"',
    'OTHER_LDFLAGS' => '-lbarretenberg -lapi -lclient_ivc -lhonk -lultra_honk -lgoblin -lprotogalaxy -leccvm -ltranslator_vm -lcircuit_checker -lrelations -lsumcheck -lcommitment_schemes -ltranscript -ltrace_to_polynomials -lpolynomials -lecc -lnumeric -lsrs -ldsl -lenv -lcrypto_sha256 -lcrypto_pedersen_hash -lcrypto_pedersen_commitment -lcrypto_blake2s -lcrypto_blake3s -lcrypto_keccak -lcrypto_poseidon2 -lstdlib_circuit_builders -lstdlib_primitives -lstdlib_schnorr -lstdlib_aes128 -lstdlib_sha256 -lstdlib_blake2s -lstdlib_blake3s -lstdlib_keccak -lstdlib_pedersen_hash -lstdlib_pedersen_commitment -lstdlib_poseidon2 -lstdlib_transcript -lstdlib_honk_verifier -lstdlib_eccvm_verifier -lstdlib_goblin_verifier -lstdlib_merge_verifier -lstdlib_translator_vm_verifier -lstdlib_protogalaxy_verifier -lext_starknet_crypto_poseidon -lcommon -ldeflate -llmdb -lc++',
    'SWIFT_VERSION' => '6.0',
    'BBSWIFT_USE_LOCAL_BUILD' => '1'
  }
  
  # Library dependencies
  s.libraries = "c++"
end
