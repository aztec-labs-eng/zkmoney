public func acir_vk_as_fields_mega_honk_swift(_ vk_buf: UnsafeBufferPointer<UInt8>) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$acir_vk_as_fields_mega_honk_swift(vk_buf.toFfiSlice()))
}
public func acir_prove_aztec_client_swift(_ ivc_inputs_buf: UnsafeBufferPointer<UInt8>) -> ProofAndVk {
    ProofAndVk(ptr: __swift_bridge__$acir_prove_aztec_client_swift(ivc_inputs_buf.toFfiSlice()))
}
public func acir_verify_aztec_client_swift(_ proof_buf: UnsafeBufferPointer<UInt8>, _ vk_buf: UnsafeBufferPointer<UInt8>) -> Bool {
    __swift_bridge__$acir_verify_aztec_client_swift(proof_buf.toFfiSlice(), vk_buf.toFfiSlice())
}
public func acir_gates_aztec_client_swift(_ ivc_inputs_buf: UnsafeBufferPointer<UInt8>) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$acir_gates_aztec_client_swift(ivc_inputs_buf.toFfiSlice()))
}
public func aes_encrypt_buffer_cbc_swift(_ input: UnsafeBufferPointer<UInt8>, _ iv: UnsafeBufferPointer<UInt8>, _ key: UnsafeBufferPointer<UInt8>) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$aes_encrypt_buffer_cbc_swift(input.toFfiSlice(), iv.toFfiSlice(), key.toFfiSlice()))
}
public func aes_decrypt_buffer_cbc_swift(_ input: UnsafeBufferPointer<UInt8>, _ iv: UnsafeBufferPointer<UInt8>, _ key: UnsafeBufferPointer<UInt8>) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$aes_decrypt_buffer_cbc_swift(input.toFfiSlice(), iv.toFfiSlice(), key.toFfiSlice()))
}
public func blake2s_swift(_ inputs: UnsafeBufferPointer<UInt8>) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$blake2s_swift(inputs.toFfiSlice()))
}
public func blake2s_to_field_swift(_ inputs: UnsafeBufferPointer<UInt8>) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$blake2s_to_field_swift(inputs.toFfiSlice()))
}
public func bn254_fr_sqrt_swift(_ fr_buf: UnsafeBufferPointer<UInt8>) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$bn254_fr_sqrt_swift(fr_buf.toFfiSlice()))
}
public func ecdsa_compute_public_key_swift(_ private_key: UnsafeBufferPointer<UInt8>) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$ecdsa_compute_public_key_swift(private_key.toFfiSlice()))
}
public func ecdsa_construct_signature_swift(_ message: UnsafeBufferPointer<UInt8>, _ private_key: UnsafeBufferPointer<UInt8>) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$ecdsa_construct_signature_swift(message.toFfiSlice(), private_key.toFfiSlice()))
}
public func ecdsa_recover_public_key_from_signature_swift(_ message: UnsafeBufferPointer<UInt8>, _ sig_r: UnsafeBufferPointer<UInt8>, _ sig_s: UnsafeBufferPointer<UInt8>, _ sig_v: UInt8) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$ecdsa_recover_public_key_from_signature_swift(message.toFfiSlice(), sig_r.toFfiSlice(), sig_s.toFfiSlice(), sig_v))
}
public func ecdsa_verify_signature_swift(_ message: UnsafeBufferPointer<UInt8>, _ public_key: UnsafeBufferPointer<UInt8>, _ sig_r: UnsafeBufferPointer<UInt8>, _ sig_s: UnsafeBufferPointer<UInt8>, _ sig_v: UInt8) -> Bool {
    __swift_bridge__$ecdsa_verify_signature_swift(message.toFfiSlice(), public_key.toFfiSlice(), sig_r.toFfiSlice(), sig_s.toFfiSlice(), sig_v)
}
public func ecdsa_r_compute_public_key_swift(_ private_key: UnsafeBufferPointer<UInt8>) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$ecdsa_r_compute_public_key_swift(private_key.toFfiSlice()))
}
public func ecdsa_r_construct_signature_swift(_ message: UnsafeBufferPointer<UInt8>, _ private_key: UnsafeBufferPointer<UInt8>) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$ecdsa_r_construct_signature_swift(message.toFfiSlice(), private_key.toFfiSlice()))
}
public func ecdsa_r_recover_public_key_from_signature_swift(_ message: UnsafeBufferPointer<UInt8>, _ sig_r: UnsafeBufferPointer<UInt8>, _ sig_s: UnsafeBufferPointer<UInt8>, _ sig_v: UInt8) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$ecdsa_r_recover_public_key_from_signature_swift(message.toFfiSlice(), sig_r.toFfiSlice(), sig_s.toFfiSlice(), sig_v))
}
public func ecdsa_r_verify_signature_swift(_ message: UnsafeBufferPointer<UInt8>, _ public_key: UnsafeBufferPointer<UInt8>, _ sig_r: UnsafeBufferPointer<UInt8>, _ sig_s: UnsafeBufferPointer<UInt8>, _ sig_v: UInt8) -> Bool {
    __swift_bridge__$ecdsa_r_verify_signature_swift(message.toFfiSlice(), public_key.toFfiSlice(), sig_r.toFfiSlice(), sig_s.toFfiSlice(), sig_v)
}
public func ecc_grumpkin_mul_swift(_ point_buf: UnsafeBufferPointer<UInt8>, _ scalar_buf: UnsafeBufferPointer<UInt8>) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$ecc_grumpkin_mul_swift(point_buf.toFfiSlice(), scalar_buf.toFfiSlice()))
}
public func ecc_grumpkin_add_swift(_ point_a_buf: UnsafeBufferPointer<UInt8>, _ point_b_buf: UnsafeBufferPointer<UInt8>) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$ecc_grumpkin_add_swift(point_a_buf.toFfiSlice(), point_b_buf.toFfiSlice()))
}
public func ecc_grumpkin_batch_mul_swift(_ points_buf: UnsafeBufferPointer<UInt8>, _ scalar_buf: UnsafeBufferPointer<UInt8>, _ num_points: UInt32) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$ecc_grumpkin_batch_mul_swift(points_buf.toFfiSlice(), scalar_buf.toFfiSlice(), num_points))
}
public func ecc_grumpkin_get_random_scalar_mod_circuit_modulus_swift() -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$ecc_grumpkin_get_random_scalar_mod_circuit_modulus_swift())
}
public func ecc_grumpkin_reduce512_buffer_mod_circuit_modulus_swift(_ input: UnsafeBufferPointer<UInt8>) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$ecc_grumpkin_reduce512_buffer_mod_circuit_modulus_swift(input.toFfiSlice()))
}
public func pedersen_commit_swift(_ inputs: UnsafeBufferPointer<UInt8>, _ hash_index: UInt32) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$pedersen_commit_swift(inputs.toFfiSlice(), hash_index))
}
public func pedersen_hash_swift(_ inputs: UnsafeBufferPointer<UInt8>, _ hash_index: UInt32) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$pedersen_hash_swift(inputs.toFfiSlice(), hash_index))
}
public func pedersen_hashes_swift(_ inputs: UnsafeBufferPointer<UInt8>, _ hash_index: UInt32) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$pedersen_hashes_swift(inputs.toFfiSlice(), hash_index))
}
public func pedersen_hash_buffer_swift(_ inputs: UnsafeBufferPointer<UInt8>, _ hash_index: UInt32) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$pedersen_hash_buffer_swift(inputs.toFfiSlice(), hash_index))
}
public func poseidon2_hash_swift(_ inputs: UnsafeBufferPointer<UInt8>) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$poseidon2_hash_swift(inputs.toFfiSlice()))
}
public func poseidon2_hashes_swift(_ inputs: UnsafeBufferPointer<UInt8>) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$poseidon2_hashes_swift(inputs.toFfiSlice()))
}
public func poseidon2_permutation_swift(_ inputs: UnsafeBufferPointer<UInt8>) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$poseidon2_permutation_swift(inputs.toFfiSlice()))
}
public func schnorr_compute_public_key_swift(_ private_key: UnsafeBufferPointer<UInt8>) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$schnorr_compute_public_key_swift(private_key.toFfiSlice()))
}
public func schnorr_construct_signature_swift(_ message: UnsafeBufferPointer<UInt8>, _ private_key: UnsafeBufferPointer<UInt8>) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$schnorr_construct_signature_swift(message.toFfiSlice(), private_key.toFfiSlice()))
}
public func schnorr_verify_signature_swift(_ message: UnsafeBufferPointer<UInt8>, _ public_key: UnsafeBufferPointer<UInt8>, _ sig_s: UnsafeBufferPointer<UInt8>, _ sig_e: UnsafeBufferPointer<UInt8>) -> Bool {
    __swift_bridge__$schnorr_verify_signature_swift(message.toFfiSlice(), public_key.toFfiSlice(), sig_s.toFfiSlice(), sig_e.toFfiSlice())
}
public func schnorr_multisig_create_multisig_public_key_swift(_ public_key: UnsafeBufferPointer<UInt8>) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$schnorr_multisig_create_multisig_public_key_swift(public_key.toFfiSlice()))
}
public func ecc_secp256k1_mul_swift(_ point_buf: UnsafeBufferPointer<UInt8>, _ scalar_buf: UnsafeBufferPointer<UInt8>) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$ecc_secp256k1_mul_swift(point_buf.toFfiSlice(), scalar_buf.toFfiSlice()))
}
public func ecc_secp256k1_get_random_scalar_mod_circuit_modulus_swift() -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$ecc_secp256k1_get_random_scalar_mod_circuit_modulus_swift())
}
public func ecc_secp256k1_reduce512_buffer_mod_circuit_modulus_swift(_ input: UnsafeBufferPointer<UInt8>) -> RustVec<UInt8> {
    RustVec(ptr: __swift_bridge__$ecc_secp256k1_reduce512_buffer_mod_circuit_modulus_swift(input.toFfiSlice()))
}
public func srs_init_srs_swift(_ points_buf: UnsafeBufferPointer<UInt8>, _ num_points: UInt32, _ g2_point_buf: UnsafeBufferPointer<UInt8>) {
    __swift_bridge__$srs_init_srs_swift(points_buf.toFfiSlice(), num_points, g2_point_buf.toFfiSlice())
}
public func srs_init_grumpkin_srs_swift(_ points_buf: UnsafeBufferPointer<UInt8>, _ num_points: UInt32) {
    __swift_bridge__$srs_init_grumpkin_srs_swift(points_buf.toFfiSlice(), num_points)
}
public func srs_init_srs_from_bundle_swift<GenericToRustStr: ToRustStr>(_ path: GenericToRustStr, _ num_points: UInt32) throws -> () {
    return path.toRustStr({ pathAsRustStr in
        try { let val = __swift_bridge__$srs_init_srs_from_bundle_swift(pathAsRustStr, num_points); if val != nil { throw RustString(ptr: val!) } else { return } }()
    })
}
public func srs_init_grumpkin_srs_from_bundle_swift<GenericToRustStr: ToRustStr>(_ path: GenericToRustStr, _ num_points: UInt32) throws -> () {
    return path.toRustStr({ pathAsRustStr in
        try { let val = __swift_bridge__$srs_init_grumpkin_srs_from_bundle_swift(pathAsRustStr, num_points); if val != nil { throw RustString(ptr: val!) } else { return } }()
    })
}

public class ProofAndVk: ProofAndVkRefMut {
    var isOwned: Bool = true

    public override init(ptr: UnsafeMutableRawPointer) {
        super.init(ptr: ptr)
    }

    deinit {
        if isOwned {
            __swift_bridge__$ProofAndVk$_free(ptr)
        }
    }
}
public class ProofAndVkRefMut: ProofAndVkRef {
    public override init(ptr: UnsafeMutableRawPointer) {
        super.init(ptr: ptr)
    }
}
public class ProofAndVkRef {
    var ptr: UnsafeMutableRawPointer

    public init(ptr: UnsafeMutableRawPointer) {
        self.ptr = ptr
    }
}
extension ProofAndVkRef {
    public func proof() -> RustVec<UInt8> {
        RustVec(ptr: __swift_bridge__$ProofAndVk$proof(ptr))
    }

    public func vk() -> RustVec<UInt8> {
        RustVec(ptr: __swift_bridge__$ProofAndVk$vk(ptr))
    }
}
extension ProofAndVk: Vectorizable {
    public static func vecOfSelfNew() -> UnsafeMutableRawPointer {
        __swift_bridge__$Vec_ProofAndVk$new()
    }

    public static func vecOfSelfFree(vecPtr: UnsafeMutableRawPointer) {
        __swift_bridge__$Vec_ProofAndVk$drop(vecPtr)
    }

    public static func vecOfSelfPush(vecPtr: UnsafeMutableRawPointer, value: ProofAndVk) {
        __swift_bridge__$Vec_ProofAndVk$push(vecPtr, {value.isOwned = false; return value.ptr;}())
    }

    public static func vecOfSelfPop(vecPtr: UnsafeMutableRawPointer) -> Optional<Self> {
        let pointer = __swift_bridge__$Vec_ProofAndVk$pop(vecPtr)
        if pointer == nil {
            return nil
        } else {
            return (ProofAndVk(ptr: pointer!) as! Self)
        }
    }

    public static func vecOfSelfGet(vecPtr: UnsafeMutableRawPointer, index: UInt) -> Optional<ProofAndVkRef> {
        let pointer = __swift_bridge__$Vec_ProofAndVk$get(vecPtr, index)
        if pointer == nil {
            return nil
        } else {
            return ProofAndVkRef(ptr: pointer!)
        }
    }

    public static func vecOfSelfGetMut(vecPtr: UnsafeMutableRawPointer, index: UInt) -> Optional<ProofAndVkRefMut> {
        let pointer = __swift_bridge__$Vec_ProofAndVk$get_mut(vecPtr, index)
        if pointer == nil {
            return nil
        } else {
            return ProofAndVkRefMut(ptr: pointer!)
        }
    }

    public static func vecOfSelfAsPtr(vecPtr: UnsafeMutableRawPointer) -> UnsafePointer<ProofAndVkRef> {
        UnsafePointer<ProofAndVkRef>(OpaquePointer(__swift_bridge__$Vec_ProofAndVk$as_ptr(vecPtr)))
    }

    public static func vecOfSelfLen(vecPtr: UnsafeMutableRawPointer) -> UInt {
        __swift_bridge__$Vec_ProofAndVk$len(vecPtr)
    }
}


public class Fr: FrRefMut {
    var isOwned: Bool = true

    public override init(ptr: UnsafeMutableRawPointer) {
        super.init(ptr: ptr)
    }

    deinit {
        if isOwned {
            __swift_bridge__$Fr$_free(ptr)
        }
    }
}
public class FrRefMut: FrRef {
    public override init(ptr: UnsafeMutableRawPointer) {
        super.init(ptr: ptr)
    }
}
public class FrRef {
    var ptr: UnsafeMutableRawPointer

    public init(ptr: UnsafeMutableRawPointer) {
        self.ptr = ptr
    }
}
extension Fr: Vectorizable {
    public static func vecOfSelfNew() -> UnsafeMutableRawPointer {
        __swift_bridge__$Vec_Fr$new()
    }

    public static func vecOfSelfFree(vecPtr: UnsafeMutableRawPointer) {
        __swift_bridge__$Vec_Fr$drop(vecPtr)
    }

    public static func vecOfSelfPush(vecPtr: UnsafeMutableRawPointer, value: Fr) {
        __swift_bridge__$Vec_Fr$push(vecPtr, {value.isOwned = false; return value.ptr;}())
    }

    public static func vecOfSelfPop(vecPtr: UnsafeMutableRawPointer) -> Optional<Self> {
        let pointer = __swift_bridge__$Vec_Fr$pop(vecPtr)
        if pointer == nil {
            return nil
        } else {
            return (Fr(ptr: pointer!) as! Self)
        }
    }

    public static func vecOfSelfGet(vecPtr: UnsafeMutableRawPointer, index: UInt) -> Optional<FrRef> {
        let pointer = __swift_bridge__$Vec_Fr$get(vecPtr, index)
        if pointer == nil {
            return nil
        } else {
            return FrRef(ptr: pointer!)
        }
    }

    public static func vecOfSelfGetMut(vecPtr: UnsafeMutableRawPointer, index: UInt) -> Optional<FrRefMut> {
        let pointer = __swift_bridge__$Vec_Fr$get_mut(vecPtr, index)
        if pointer == nil {
            return nil
        } else {
            return FrRefMut(ptr: pointer!)
        }
    }

    public static func vecOfSelfAsPtr(vecPtr: UnsafeMutableRawPointer) -> UnsafePointer<FrRef> {
        UnsafePointer<FrRef>(OpaquePointer(__swift_bridge__$Vec_Fr$as_ptr(vecPtr)))
    }

    public static func vecOfSelfLen(vecPtr: UnsafeMutableRawPointer) -> UInt {
        __swift_bridge__$Vec_Fr$len(vecPtr)
    }
}


public class Point: PointRefMut {
    var isOwned: Bool = true

    public override init(ptr: UnsafeMutableRawPointer) {
        super.init(ptr: ptr)
    }

    deinit {
        if isOwned {
            __swift_bridge__$Point$_free(ptr)
        }
    }
}
public class PointRefMut: PointRef {
    public override init(ptr: UnsafeMutableRawPointer) {
        super.init(ptr: ptr)
    }
}
public class PointRef {
    var ptr: UnsafeMutableRawPointer

    public init(ptr: UnsafeMutableRawPointer) {
        self.ptr = ptr
    }
}
extension Point: Vectorizable {
    public static func vecOfSelfNew() -> UnsafeMutableRawPointer {
        __swift_bridge__$Vec_Point$new()
    }

    public static func vecOfSelfFree(vecPtr: UnsafeMutableRawPointer) {
        __swift_bridge__$Vec_Point$drop(vecPtr)
    }

    public static func vecOfSelfPush(vecPtr: UnsafeMutableRawPointer, value: Point) {
        __swift_bridge__$Vec_Point$push(vecPtr, {value.isOwned = false; return value.ptr;}())
    }

    public static func vecOfSelfPop(vecPtr: UnsafeMutableRawPointer) -> Optional<Self> {
        let pointer = __swift_bridge__$Vec_Point$pop(vecPtr)
        if pointer == nil {
            return nil
        } else {
            return (Point(ptr: pointer!) as! Self)
        }
    }

    public static func vecOfSelfGet(vecPtr: UnsafeMutableRawPointer, index: UInt) -> Optional<PointRef> {
        let pointer = __swift_bridge__$Vec_Point$get(vecPtr, index)
        if pointer == nil {
            return nil
        } else {
            return PointRef(ptr: pointer!)
        }
    }

    public static func vecOfSelfGetMut(vecPtr: UnsafeMutableRawPointer, index: UInt) -> Optional<PointRefMut> {
        let pointer = __swift_bridge__$Vec_Point$get_mut(vecPtr, index)
        if pointer == nil {
            return nil
        } else {
            return PointRefMut(ptr: pointer!)
        }
    }

    public static func vecOfSelfAsPtr(vecPtr: UnsafeMutableRawPointer) -> UnsafePointer<PointRef> {
        UnsafePointer<PointRef>(OpaquePointer(__swift_bridge__$Vec_Point$as_ptr(vecPtr)))
    }

    public static func vecOfSelfLen(vecPtr: UnsafeMutableRawPointer) -> UInt {
        __swift_bridge__$Vec_Point$len(vecPtr)
    }
}



