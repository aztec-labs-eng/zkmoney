import Foundation
import BBSwiftLib

// Import the FfiSlice struct from C
public typealias FfiSlice = __private__FfiSlice

public class RustVec {
    var ptr: UnsafeMutableRawPointer
    var isOwned: Bool = true

    public init(ptr: UnsafeMutableRawPointer) {
        self.ptr = ptr
    }

    deinit {
        if isOwned {
            __swift_bridge__$Vec_u8$_free(ptr)
        }
    }
    
    public func toArray() -> [UInt8] {
        let len = __swift_bridge__$Vec_u8$len(ptr)
        let dataPtr = __swift_bridge__$Vec_u8$as_ptr(ptr)
        let buffer = UnsafeBufferPointer<UInt8>(start: dataPtr, count: Int(len))
        return Array(buffer)
    }
}

// Data extension to convert to FfiSlice
extension Data {
    func toFfiSlice() -> FfiSlice {
        return self.withUnsafeBytes { bytes in
            FfiSlice(start: UnsafeMutablePointer(mutating: bytes.bindMemory(to: UInt8.self).baseAddress), len: UInt(self.count))
        }
    }
}

// UnsafeBufferPointer extension to convert to FfiSlice
extension UnsafeBufferPointer<UInt8> {
    func toFfiSlice() -> FfiSlice {
        return FfiSlice(start: UnsafeMutablePointer(mutating: self.baseAddress), len: UInt(self.count))
    }
}

// Explicit C function declarations
@_silgen_name("__swift_bridge__$Vec_u8$_free")
func __swift_bridge__$Vec_u8$_free(_ ptr: UnsafeMutableRawPointer)

@_silgen_name("__swift_bridge__$Vec_u8$len")
func __swift_bridge__$Vec_u8$len(_ ptr: UnsafeMutableRawPointer) -> UInt

@_silgen_name("__swift_bridge__$Vec_u8$as_ptr")
func __swift_bridge__$Vec_u8$as_ptr(_ ptr: UnsafeMutableRawPointer) -> UnsafePointer<UInt8>

// ACIR functions
@_silgen_name("__swift_bridge__$acir_vk_as_fields_mega_honk_swift")
func acir_vk_as_fields_mega_honk_swift(_ vk_buf: FfiSlice) -> UnsafeMutableRawPointer?

// AES functions
@_silgen_name("__swift_bridge__$aes_encrypt_buffer_cbc_swift")
func aes_encrypt_buffer_cbc_swift(_ input: FfiSlice, _ iv: FfiSlice, _ key: FfiSlice) -> UnsafeMutableRawPointer?

@_silgen_name("__swift_bridge__$aes_decrypt_buffer_cbc_swift")
func aes_decrypt_buffer_cbc_swift(_ input: FfiSlice, _ iv: FfiSlice, _ key: FfiSlice) -> UnsafeMutableRawPointer?

// Blake2s functions
@_silgen_name("__swift_bridge__$blake2s_swift")
func blake2s_swift(_ inputs: FfiSlice) -> UnsafeMutableRawPointer?

@_silgen_name("__swift_bridge__$blake2s_to_field_swift")
func blake2s_to_field_swift(_ inputs: FfiSlice) -> UnsafeMutableRawPointer?

// ECDSA secp256k1 functions
@_silgen_name("__swift_bridge__$ecdsa_compute_public_key_swift")
func ecdsa_compute_public_key_swift(_ private_key: FfiSlice) -> UnsafeMutableRawPointer?

@_silgen_name("__swift_bridge__$ecdsa_construct_signature_swift")
func ecdsa_construct_signature_swift(_ message: FfiSlice, _ private_key: FfiSlice) -> UnsafeMutableRawPointer?

@_silgen_name("__swift_bridge__$ecdsa_recover_public_key_from_signature_swift")
func ecdsa_recover_public_key_from_signature_swift(_ message: FfiSlice, _ sig_r: FfiSlice, _ sig_s: FfiSlice, _ sig_v: UInt8) -> UnsafeMutableRawPointer?

@_silgen_name("__swift_bridge__$ecdsa_verify_signature_swift")
func ecdsa_verify_signature_swift(_ message: FfiSlice, _ public_key: FfiSlice, _ sig_r: FfiSlice, _ sig_s: FfiSlice, _ sig_v: UInt8) -> Bool

// ECDSA secp256r1 functions
@_silgen_name("__swift_bridge__$ecdsa_r_compute_public_key_swift")
func ecdsa_r_compute_public_key_swift(_ private_key: FfiSlice) -> UnsafeMutableRawPointer?

@_silgen_name("__swift_bridge__$ecdsa_r_construct_signature_swift")
func ecdsa_r_construct_signature_swift(_ message: FfiSlice, _ private_key: FfiSlice) -> UnsafeMutableRawPointer?

@_silgen_name("__swift_bridge__$ecdsa_r_recover_public_key_from_signature_swift")
func ecdsa_r_recover_public_key_from_signature_swift(_ message: FfiSlice, _ sig_r: FfiSlice, _ sig_s: FfiSlice, _ sig_v: UInt8) -> UnsafeMutableRawPointer?

@_silgen_name("__swift_bridge__$ecdsa_r_verify_signature_swift")
func ecdsa_r_verify_signature_swift(_ message: FfiSlice, _ public_key: FfiSlice, _ sig_r: FfiSlice, _ sig_s: FfiSlice, _ sig_v: UInt8) -> Bool

// Grumpkin functions
@_silgen_name("__swift_bridge__$ecc_grumpkin_mul_swift")
func ecc_grumpkin_mul_swift(_ point_buf: FfiSlice, _ scalar_buf: FfiSlice) -> UnsafeMutableRawPointer?

@_silgen_name("__swift_bridge__$ecc_grumpkin_add_swift")
func ecc_grumpkin_add_swift(_ point_a_buf: FfiSlice, _ point_b_buf: FfiSlice) -> UnsafeMutableRawPointer?

@_silgen_name("__swift_bridge__$ecc_grumpkin_batch_mul_swift")
func ecc_grumpkin_batch_mul_swift(_ points_buf: FfiSlice, _ scalar_buf: FfiSlice, _ num_points: UInt32) -> UnsafeMutableRawPointer?

@_silgen_name("__swift_bridge__$ecc_grumpkin_get_random_scalar_mod_circuit_modulus_swift")
func ecc_grumpkin_get_random_scalar_mod_circuit_modulus_swift() -> UnsafeMutableRawPointer?

@_silgen_name("__swift_bridge__$ecc_grumpkin_reduce512_buffer_mod_circuit_modulus_swift")
func ecc_grumpkin_reduce512_buffer_mod_circuit_modulus_swift(_ input: FfiSlice) -> UnsafeMutableRawPointer?

// Pedersen functions
@_silgen_name("__swift_bridge__$pedersen_commit_swift")
func pedersen_commit_swift(_ inputs: FfiSlice, _ hash_index: UInt32) -> UnsafeMutableRawPointer?

@_silgen_name("__swift_bridge__$pedersen_hash_swift")
func pedersen_hash_swift(_ inputs: FfiSlice, _ hash_index: UInt32) -> UnsafeMutableRawPointer?

@_silgen_name("__swift_bridge__$pedersen_hashes_swift")
func pedersen_hashes_swift(_ inputs: FfiSlice, _ hash_index: UInt32) -> UnsafeMutableRawPointer?

@_silgen_name("__swift_bridge__$pedersen_hash_buffer_swift")
func pedersen_hash_buffer_swift(_ inputs: FfiSlice, _ hash_index: UInt32) -> UnsafeMutableRawPointer?

// Poseidon2 functions
@_silgen_name("__swift_bridge__$poseidon2_hash_swift")
func poseidon2_hash_swift(_ inputs: FfiSlice) -> UnsafeMutableRawPointer?

@_silgen_name("__swift_bridge__$poseidon2_hashes_swift")
func poseidon2_hashes_swift(_ inputs: FfiSlice) -> UnsafeMutableRawPointer?

@_silgen_name("__swift_bridge__$poseidon2_permutation_swift")
func poseidon2_permutation_swift(_ inputs: FfiSlice) -> UnsafeMutableRawPointer?

// Schnorr functions
@_silgen_name("__swift_bridge__$schnorr_compute_public_key_swift")
func schnorr_compute_public_key_swift(_ private_key: FfiSlice) -> UnsafeMutableRawPointer?

@_silgen_name("__swift_bridge__$schnorr_construct_signature_swift")
func schnorr_construct_signature_swift(_ message: FfiSlice, _ private_key: FfiSlice) -> UnsafeMutableRawPointer?

@_silgen_name("__swift_bridge__$schnorr_verify_signature_swift")
func schnorr_verify_signature_swift(_ message: FfiSlice, _ public_key: FfiSlice, _ sig_s: FfiSlice, _ sig_e: FfiSlice) -> Bool

@_silgen_name("__swift_bridge__$schnorr_multisig_create_multisig_public_key_swift")
func schnorr_multisig_create_multisig_public_key_swift(_ public_key: FfiSlice) -> UnsafeMutableRawPointer?
