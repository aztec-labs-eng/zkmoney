#import "HybridBBRN.hpp"
#import <dispatch/dispatch.h>
#import <vector>
#import <cstring>

namespace margelo::nitro::bbrn {

// Helper: Create ArrayBuffer from Rust-allocated memory (takes ownership)
static std::shared_ptr<ArrayBuffer> makeBufferFromRust(uint8_t* ptr, size_t len) {
  if (ptr == nullptr || len == 0) {
    return ArrayBuffer::allocate(0);
  }
  
  // Copy data and free Rust buffer
  auto buffer = ArrayBuffer::allocate(len);
  std::memcpy(buffer->data(), ptr, len);
  bb_free_buffer(ptr, len);
  return buffer;
}

// Helper: Create ArrayBuffer with fixed size output
static std::shared_ptr<ArrayBuffer> makeBufferWithSize(size_t size) {
  return ArrayBuffer::allocate(size);
}

// Helper: Fetch last error from Rust and build a descriptive error message
static std::string getLastError(const char* fallback) {
  char* err_ptr = nullptr;
  size_t err_len = 0;
  if (bb_get_last_error(&err_ptr, &err_len) && err_ptr != nullptr && err_len > 0) {
    std::string msg(err_ptr, err_len);
    bb_free_buffer(reinterpret_cast<uint8_t*>(err_ptr), err_len);
    return msg;
  }
  return std::string(fallback);
}

// ============================================================================
// SRS Initialization
// ============================================================================

void HybridBBRN::srsInitSrs(const std::string& path, double numPoints) {
  bool success = bb_srs_init_srs(path.c_str(), static_cast<uint32_t>(numPoints));
  if (!success) {
    throw std::runtime_error(getLastError("bb_srs_init_srs failed"));
  }
}

void HybridBBRN::srsInitGrumpkinSrs(const std::string& path, double numPoints) {
  bool success = bb_srs_init_grumpkin_srs(path.c_str(), static_cast<uint32_t>(numPoints));
  if (!success) {
    throw std::runtime_error(getLastError("bb_srs_init_grumpkin_srs failed"));
  }
}

// ============================================================================
// Proving
// ============================================================================

std::shared_ptr<Promise<std::tuple<std::shared_ptr<ArrayBuffer>, std::shared_ptr<ArrayBuffer>>>>
HybridBBRN::chonkProve(const std::shared_ptr<ArrayBuffer>& rawStepsMsgpack) {
  // Copy input for background thread
  std::vector<uint8_t> inputCopy(rawStepsMsgpack->data(),
                                  rawStepsMsgpack->data() + rawStepsMsgpack->size());
  
  return Promise<std::tuple<std::shared_ptr<ArrayBuffer>, std::shared_ptr<ArrayBuffer>>>::async(
    [inputCopy = std::move(inputCopy)]() {
      uint8_t* proof_ptr = nullptr;
      size_t proof_len = 0;
      uint8_t* vk_ptr = nullptr;
      size_t vk_len = 0;
      
      bool success = bb_acir_prove_aztec_client(
        inputCopy.data(), inputCopy.size(),
        &proof_ptr, &proof_len,
        &vk_ptr, &vk_len
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_acir_prove_aztec_client failed"));
      }
      
      auto proofBuffer = makeBufferFromRust(proof_ptr, proof_len);
      auto vkBuffer = makeBufferFromRust(vk_ptr, vk_len);
      
      return std::make_tuple(proofBuffer, vkBuffer);
    }
  );
}

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::chonkGates(const std::shared_ptr<ArrayBuffer>& ivcInputs) {
  std::vector<uint8_t> inputCopy(ivcInputs->data(),
                                  ivcInputs->data() + ivcInputs->size());
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [inputCopy = std::move(inputCopy)]() {
      uint8_t* gates_ptr = nullptr;
      size_t gates_len = 0;
      
      bool success = bb_acir_gates_aztec_client(
        inputCopy.data(), inputCopy.size(),
        &gates_ptr, &gates_len
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_acir_gates_aztec_client failed"));
      }
      
      return makeBufferFromRust(gates_ptr, gates_len);
    }
  );
}

// ============================================================================
// VK Serialization
// ============================================================================

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::vkAsFieldsMegaHonk(const std::shared_ptr<ArrayBuffer>& vk) {
  std::vector<uint8_t> inputCopy(vk->data(), vk->data() + vk->size());
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [inputCopy = std::move(inputCopy)]() {
      uint8_t* out_ptr = nullptr;
      size_t out_len = 0;
      
      bool success = bb_acir_vk_as_fields_mega_honk(
        inputCopy.data(), inputCopy.size(),
        &out_ptr, &out_len
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_acir_vk_as_fields_mega_honk failed"));
      }
      
      return makeBufferFromRust(out_ptr, out_len);
    }
  );
}

// ============================================================================
// Pedersen
// ============================================================================

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::pedersenCommit(const std::shared_ptr<ArrayBuffer>& inputs, double ctxIndex) {
  std::vector<uint8_t> inputCopy(inputs->data(), inputs->data() + inputs->size());
  uint32_t idx = static_cast<uint32_t>(ctxIndex);
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [inputCopy = std::move(inputCopy), idx]() {
      auto result = makeBufferWithSize(64); // Point = 64 bytes
      
      bool success = bb_pedersen_commit(
        inputCopy.data(), inputCopy.size(),
        idx,
        result->data()
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_pedersen_commit failed"));
      }
      
      return result;
    }
  );
}

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::pedersenHash(const std::shared_ptr<ArrayBuffer>& inputs, double hashIndex) {
  std::vector<uint8_t> inputCopy(inputs->data(), inputs->data() + inputs->size());
  uint32_t idx = static_cast<uint32_t>(hashIndex);
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [inputCopy = std::move(inputCopy), idx]() {
      auto result = makeBufferWithSize(32); // Fr = 32 bytes
      
      bool success = bb_pedersen_hash(
        inputCopy.data(), inputCopy.size(),
        idx,
        result->data()
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_pedersen_hash failed"));
      }
      
      return result;
    }
  );
}

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::pedersenHashes(const std::shared_ptr<ArrayBuffer>& inputs, double hashIndex) {
  std::vector<uint8_t> inputCopy(inputs->data(), inputs->data() + inputs->size());
  uint32_t idx = static_cast<uint32_t>(hashIndex);
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [inputCopy = std::move(inputCopy), idx]() {
      uint8_t* out_ptr = nullptr;
      size_t out_len = 0;
      
      bool success = bb_pedersen_hashes(
        inputCopy.data(), inputCopy.size(),
        idx,
        &out_ptr, &out_len
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_pedersen_hashes failed"));
      }
      
      return makeBufferFromRust(out_ptr, out_len);
    }
  );
}

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::pedersenHashBuffer(const std::shared_ptr<ArrayBuffer>& inputs, double hashIndex) {
  std::vector<uint8_t> inputCopy(inputs->data(), inputs->data() + inputs->size());
  uint32_t idx = static_cast<uint32_t>(hashIndex);
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [inputCopy = std::move(inputCopy), idx]() {
      auto result = makeBufferWithSize(32); // Fr = 32 bytes
      
      bool success = bb_pedersen_hash_buffer(
        inputCopy.data(), inputCopy.size(),
        idx,
        result->data()
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_pedersen_hash_buffer failed"));
      }
      
      return result;
    }
  );
}

// ============================================================================
// Poseidon2
// ============================================================================

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::poseidon2Hash(const std::shared_ptr<ArrayBuffer>& inputs) {
  std::vector<uint8_t> inputCopy(inputs->data(), inputs->data() + inputs->size());
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [inputCopy = std::move(inputCopy)]() {
      // NSLog(@"[HybridBBRN:poseidon2Hash] inputLen=%lu fields=%lu",
      //       (unsigned long)inputCopy.size(), (unsigned long)(inputCopy.size() / 32));
      
      auto result = makeBufferWithSize(32); // Fr = 32 bytes
      
      bool success = bb_poseidon2_hash(
        inputCopy.data(), inputCopy.size(),
        result->data()
      );
      
      // NSLog(@"[HybridBBRN:poseidon2Hash] success=%d", success);
      
      if (!success) {
        std::string errMsg = getLastError("bb_poseidon2_hash failed");
        NSLog(@"[HybridBBRN:poseidon2Hash] ERROR: %s", errMsg.c_str());
        throw std::runtime_error(errMsg);
      }
      
      return result;
    }
  );
}

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::poseidon2Hashes(const std::shared_ptr<ArrayBuffer>& inputs) {
  std::vector<uint8_t> inputCopy(inputs->data(), inputs->data() + inputs->size());
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [inputCopy = std::move(inputCopy)]() {
      uint8_t* out_ptr = nullptr;
      size_t out_len = 0;
      
      bool success = bb_poseidon2_hashes(
        inputCopy.data(), inputCopy.size(),
        &out_ptr, &out_len
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_poseidon2_hashes failed"));
      }
      
      return makeBufferFromRust(out_ptr, out_len);
    }
  );
}

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::poseidon2Permutation(const std::shared_ptr<ArrayBuffer>& inputs) {
  std::vector<uint8_t> inputCopy(inputs->data(), inputs->data() + inputs->size());
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [inputCopy = std::move(inputCopy)]() {
      uint8_t* out_ptr = nullptr;
      size_t out_len = 0;
      
      bool success = bb_poseidon2_permutation(
        inputCopy.data(), inputCopy.size(),
        &out_ptr, &out_len
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_poseidon2_permutation failed"));
      }
      
      return makeBufferFromRust(out_ptr, out_len);
    }
  );
}

// ============================================================================
// Blake2s (sync)
// ============================================================================

std::shared_ptr<ArrayBuffer> HybridBBRN::blake2s(const std::shared_ptr<ArrayBuffer>& input) {
  auto result = makeBufferWithSize(32);
  
  bool success = bb_blake2s(
    input->data(), input->size(),
    result->data()
  );
  
  if (!success) {
    throw std::runtime_error(getLastError("bb_blake2s failed"));
  }
  
  return result;
}

std::shared_ptr<ArrayBuffer> HybridBBRN::blake2sToField(const std::shared_ptr<ArrayBuffer>& input) {
  auto result = makeBufferWithSize(32);
  
  bool success = bb_blake2s_to_field(
    input->data(), input->size(),
    result->data()
  );
  
  if (!success) {
    throw std::runtime_error(getLastError("bb_blake2s_to_field failed"));
  }
  
  return result;
}

// ============================================================================
// AES
// ============================================================================

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::aesEncryptBufferCbc(const std::shared_ptr<ArrayBuffer>& input,
                                const std::shared_ptr<ArrayBuffer>& iv,
                                const std::shared_ptr<ArrayBuffer>& key) {
  std::vector<uint8_t> inputCopy(input->data(), input->data() + input->size());
  std::vector<uint8_t> ivCopy(iv->data(), iv->data() + iv->size());
  std::vector<uint8_t> keyCopy(key->data(), key->data() + key->size());
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [inputCopy = std::move(inputCopy),
     ivCopy = std::move(ivCopy),
     keyCopy = std::move(keyCopy)]() {
      uint8_t* out_ptr = nullptr;
      size_t out_len = 0;
      
      bool success = bb_aes_encrypt_buffer_cbc(
        inputCopy.data(), inputCopy.size(),
        ivCopy.data(), ivCopy.size(),
        keyCopy.data(), keyCopy.size(),
        &out_ptr, &out_len
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_aes_encrypt_buffer_cbc failed"));
      }
      
      return makeBufferFromRust(out_ptr, out_len);
    }
  );
}

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::aesDecryptBufferCbc(const std::shared_ptr<ArrayBuffer>& input,
                                const std::shared_ptr<ArrayBuffer>& iv,
                                const std::shared_ptr<ArrayBuffer>& key) {
  std::vector<uint8_t> inputCopy(input->data(), input->data() + input->size());
  std::vector<uint8_t> ivCopy(iv->data(), iv->data() + iv->size());
  std::vector<uint8_t> keyCopy(key->data(), key->data() + key->size());
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [inputCopy = std::move(inputCopy),
     ivCopy = std::move(ivCopy),
     keyCopy = std::move(keyCopy)]() {
      uint8_t* out_ptr = nullptr;
      size_t out_len = 0;
      
      bool success = bb_aes_decrypt_buffer_cbc(
        inputCopy.data(), inputCopy.size(),
        ivCopy.data(), ivCopy.size(),
        keyCopy.data(), keyCopy.size(),
        &out_ptr, &out_len
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_aes_decrypt_buffer_cbc failed"));
      }
      
      return makeBufferFromRust(out_ptr, out_len);
    }
  );
}

// ============================================================================
// BN254 Field
// ============================================================================

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::bn254FrSqrt(const std::shared_ptr<ArrayBuffer>& fr) {
  std::vector<uint8_t> inputCopy(fr->data(), fr->data() + fr->size());
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [inputCopy = std::move(inputCopy)]() {
      auto result = makeBufferWithSize(33); // 1 byte flag + 32 bytes Fr
      
      bool success = bb_bn254_fr_sqrt(
        inputCopy.data(), inputCopy.size(),
        result->data()
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_bn254_fr_sqrt failed"));
      }
      
      return result;
    }
  );
}

// ============================================================================
// Grumpkin ECC
// ============================================================================

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::eccGrumpkinMul(const std::shared_ptr<ArrayBuffer>& point,
                           const std::shared_ptr<ArrayBuffer>& scalar) {
  std::vector<uint8_t> pointCopy(point->data(), point->data() + point->size());
  std::vector<uint8_t> scalarCopy(scalar->data(), scalar->data() + scalar->size());
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [pointCopy = std::move(pointCopy), scalarCopy = std::move(scalarCopy)]() {
      auto result = makeBufferWithSize(64); // Point = 64 bytes
      
      bool success = bb_ecc_grumpkin_mul(
        pointCopy.data(), pointCopy.size(),
        scalarCopy.data(), scalarCopy.size(),
        result->data()
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_ecc_grumpkin_mul failed"));
      }
      
      return result;
    }
  );
}

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::eccGrumpkinAdd(const std::shared_ptr<ArrayBuffer>& pointA,
                           const std::shared_ptr<ArrayBuffer>& pointB) {
  std::vector<uint8_t> aCopy(pointA->data(), pointA->data() + pointA->size());
  std::vector<uint8_t> bCopy(pointB->data(), pointB->data() + pointB->size());
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [aCopy = std::move(aCopy), bCopy = std::move(bCopy)]() {
      auto result = makeBufferWithSize(64); // Point = 64 bytes
      
      bool success = bb_ecc_grumpkin_add(
        aCopy.data(), aCopy.size(),
        bCopy.data(), bCopy.size(),
        result->data()
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_ecc_grumpkin_add failed"));
      }
      
      return result;
    }
  );
}

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::eccGrumpkinBatchMul(const std::shared_ptr<ArrayBuffer>& points,
                                const std::shared_ptr<ArrayBuffer>& scalar,
                                double numPoints) {
  std::vector<uint8_t> pointsCopy(points->data(), points->data() + points->size());
  std::vector<uint8_t> scalarCopy(scalar->data(), scalar->data() + scalar->size());
  uint32_t count = static_cast<uint32_t>(numPoints);
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [pointsCopy = std::move(pointsCopy), scalarCopy = std::move(scalarCopy), count]() {
      uint8_t* out_ptr = nullptr;
      size_t out_len = 0;
      
      bool success = bb_ecc_grumpkin_batch_mul(
        pointsCopy.data(), pointsCopy.size(),
        scalarCopy.data(),
        count,
        &out_ptr, &out_len
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_ecc_grumpkin_batch_mul failed"));
      }
      
      return makeBufferFromRust(out_ptr, out_len);
    }
  );
}

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::eccGrumpkinGetRandomScalarModCircuitModulus() {
  return Promise<std::shared_ptr<ArrayBuffer>>::async([]() {
    auto result = makeBufferWithSize(32); // Fr = 32 bytes
    
    bool success = bb_ecc_grumpkin_get_random_scalar_mod_circuit_modulus(result->data());
    
    if (!success) {
      throw std::runtime_error(getLastError("bb_ecc_grumpkin_get_random_scalar_mod_circuit_modulus failed"));
    }
    
    return result;
  });
}

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::eccGrumpkinReduce512BufferModCircuitModulus(const std::shared_ptr<ArrayBuffer>& uint512Buf) {
  std::vector<uint8_t> inputCopy(uint512Buf->data(), uint512Buf->data() + uint512Buf->size());
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [inputCopy = std::move(inputCopy)]() {
      auto result = makeBufferWithSize(32); // Fr = 32 bytes
      
      bool success = bb_ecc_grumpkin_reduce512_buffer_mod_circuit_modulus(
        inputCopy.data(), inputCopy.size(),
        result->data()
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_ecc_grumpkin_reduce512_buffer_mod_circuit_modulus failed"));
      }
      
      return result;
    }
  );
}

// ============================================================================
// ECDSA secp256k1
// ============================================================================

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::ecdsaComputePublicKey(const std::shared_ptr<ArrayBuffer>& privateKey) {
  std::vector<uint8_t> keyCopy(privateKey->data(), privateKey->data() + privateKey->size());
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [keyCopy = std::move(keyCopy)]() {
      auto result = makeBufferWithSize(64); // Public key = 64 bytes
      
      bool success = bb_ecdsa_compute_public_key(
        keyCopy.data(), keyCopy.size(),
        result->data()
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_ecdsa_compute_public_key failed"));
      }
      
      return result;
    }
  );
}

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::ecdsaConstructSignature(const std::shared_ptr<ArrayBuffer>& message,
                                    const std::shared_ptr<ArrayBuffer>& privateKey) {
  std::vector<uint8_t> msgCopy(message->data(), message->data() + message->size());
  std::vector<uint8_t> keyCopy(privateKey->data(), privateKey->data() + privateKey->size());
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [msgCopy = std::move(msgCopy), keyCopy = std::move(keyCopy)]() {
      auto result = makeBufferWithSize(65); // Signature = 65 bytes (r + s + v)
      
      bool success = bb_ecdsa_construct_signature(
        msgCopy.data(), msgCopy.size(),
        keyCopy.data(), keyCopy.size(),
        result->data()
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_ecdsa_construct_signature failed"));
      }
      
      return result;
    }
  );
}

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::ecdsaRecoverPublicKeyFromSignature(const std::shared_ptr<ArrayBuffer>& message,
                                                const std::shared_ptr<ArrayBuffer>& sigR,
                                                const std::shared_ptr<ArrayBuffer>& sigS,
                                                double sigV) {
  std::vector<uint8_t> msgCopy(message->data(), message->data() + message->size());
  std::vector<uint8_t> rCopy(sigR->data(), sigR->data() + sigR->size());
  std::vector<uint8_t> sCopy(sigS->data(), sigS->data() + sigS->size());
  uint8_t v = static_cast<uint8_t>(sigV);
  
  // Combine r, s, v into a single signature buffer
  std::vector<uint8_t> sigCombined(65);
  std::memcpy(sigCombined.data(), rCopy.data(), 32);
  std::memcpy(sigCombined.data() + 32, sCopy.data(), 32);
  sigCombined[64] = v;
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [msgCopy = std::move(msgCopy), sigCombined = std::move(sigCombined)]() {
      auto result = makeBufferWithSize(64); // Public key = 64 bytes
      
      bool success = bb_ecdsa_recover_public_key_from_signature(
        msgCopy.data(), msgCopy.size(),
        sigCombined.data(), sigCombined.size(),
        result->data()
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_ecdsa_recover_public_key_from_signature failed"));
      }
      
      return result;
    }
  );
}

std::shared_ptr<Promise<bool>>
HybridBBRN::ecdsaVerifySignature(const std::shared_ptr<ArrayBuffer>& message,
                                 const std::shared_ptr<ArrayBuffer>& publicKey,
                                 const std::shared_ptr<ArrayBuffer>& sigR,
                                 const std::shared_ptr<ArrayBuffer>& sigS,
                                 double sigV) {
  std::vector<uint8_t> msgCopy(message->data(), message->data() + message->size());
  std::vector<uint8_t> pkCopy(publicKey->data(), publicKey->data() + publicKey->size());
  std::vector<uint8_t> rCopy(sigR->data(), sigR->data() + sigR->size());
  std::vector<uint8_t> sCopy(sigS->data(), sigS->data() + sigS->size());
  uint8_t v = static_cast<uint8_t>(sigV);
  
  // Combine r, s, v into a single signature buffer
  std::vector<uint8_t> sigCombined(65);
  std::memcpy(sigCombined.data(), rCopy.data(), 32);
  std::memcpy(sigCombined.data() + 32, sCopy.data(), 32);
  sigCombined[64] = v;
  
  return Promise<bool>::async(
    [msgCopy = std::move(msgCopy),
     pkCopy = std::move(pkCopy),
     sigCombined = std::move(sigCombined)]() {
      return bb_ecdsa_verify_signature(
        msgCopy.data(), msgCopy.size(),
        pkCopy.data(), pkCopy.size(),
        sigCombined.data(), sigCombined.size()
      );
    }
  );
}

// ============================================================================
// Schnorr
// ============================================================================

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::schnorrComputePublicKey(const std::shared_ptr<ArrayBuffer>& privateKey) {
  std::vector<uint8_t> keyCopy(privateKey->data(), privateKey->data() + privateKey->size());
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [keyCopy = std::move(keyCopy)]() {
      auto result = makeBufferWithSize(64); // Public key = 64 bytes
      
      bool success = bb_schnorr_compute_public_key(
        keyCopy.data(), keyCopy.size(),
        result->data()
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_schnorr_compute_public_key failed"));
      }
      
      return result;
    }
  );
}

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::schnorrConstructSignature(const std::shared_ptr<ArrayBuffer>& message,
                                       const std::shared_ptr<ArrayBuffer>& privateKey) {
  std::vector<uint8_t> msgCopy(message->data(), message->data() + message->size());
  std::vector<uint8_t> keyCopy(privateKey->data(), privateKey->data() + privateKey->size());
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [msgCopy = std::move(msgCopy), keyCopy = std::move(keyCopy)]() {
      uint8_t* out_ptr = nullptr;
      size_t out_len = 0;
      
      bool success = bb_schnorr_construct_signature(
        msgCopy.data(), msgCopy.size(),
        keyCopy.data(), keyCopy.size(),
        &out_ptr, &out_len
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_schnorr_construct_signature failed"));
      }
      
      return makeBufferFromRust(out_ptr, out_len);
    }
  );
}

std::shared_ptr<Promise<bool>>
HybridBBRN::schnorrVerifySignature(const std::shared_ptr<ArrayBuffer>& message,
                                    const std::shared_ptr<ArrayBuffer>& publicKey,
                                    const std::shared_ptr<ArrayBuffer>& sigS,
                                    const std::shared_ptr<ArrayBuffer>& sigE) {
  std::vector<uint8_t> msgCopy(message->data(), message->data() + message->size());
  std::vector<uint8_t> pkCopy(publicKey->data(), publicKey->data() + publicKey->size());
  std::vector<uint8_t> sCopy(sigS->data(), sigS->data() + sigS->size());
  std::vector<uint8_t> eCopy(sigE->data(), sigE->data() + sigE->size());
  
  // Combine s + e into signature
  std::vector<uint8_t> sigCombined(64);
  std::memcpy(sigCombined.data(), sCopy.data(), 32);
  std::memcpy(sigCombined.data() + 32, eCopy.data(), 32);
  
  return Promise<bool>::async(
    [msgCopy = std::move(msgCopy),
     pkCopy = std::move(pkCopy),
     sigCombined = std::move(sigCombined)]() {
      return bb_schnorr_verify_signature(
        msgCopy.data(), msgCopy.size(),
        pkCopy.data(), pkCopy.size(),
        sigCombined.data(), sigCombined.size()
      );
    }
  );
}

// ============================================================================
// Secp256k1 ECC
// ============================================================================

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::eccSecp256k1Mul(const std::shared_ptr<ArrayBuffer>& point,
                            const std::shared_ptr<ArrayBuffer>& scalar) {
  std::vector<uint8_t> pointCopy(point->data(), point->data() + point->size());
  std::vector<uint8_t> scalarCopy(scalar->data(), scalar->data() + scalar->size());
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [pointCopy = std::move(pointCopy), scalarCopy = std::move(scalarCopy)]() {
      auto result = makeBufferWithSize(64); // Point = 64 bytes
      
      bool success = bb_ecc_secp256k1_mul(
        pointCopy.data(), pointCopy.size(),
        scalarCopy.data(), scalarCopy.size(),
        result->data()
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_ecc_secp256k1_mul failed"));
      }
      
      return result;
    }
  );
}

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::eccSecp256k1GetRandomScalarModCircuitModulus() {
  return Promise<std::shared_ptr<ArrayBuffer>>::async([]() {
    auto result = makeBufferWithSize(32); // Fr = 32 bytes
    
    bool success = bb_ecc_secp256k1_get_random_scalar_mod_circuit_modulus(result->data());
    
    if (!success) {
      throw std::runtime_error(getLastError("bb_ecc_secp256k1_get_random_scalar_mod_circuit_modulus failed"));
    }
    
    return result;
  });
}

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::eccSecp256k1Reduce512BufferModCircuitModulus(const std::shared_ptr<ArrayBuffer>& uint512Buf) {
  std::vector<uint8_t> inputCopy(uint512Buf->data(), uint512Buf->data() + uint512Buf->size());
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [inputCopy = std::move(inputCopy)]() {
      auto result = makeBufferWithSize(32); // Fr = 32 bytes
      
      bool success = bb_ecc_secp256k1_reduce512_buffer_mod_circuit_modulus(
        inputCopy.data(), inputCopy.size(),
        result->data()
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_ecc_secp256k1_reduce512_buffer_mod_circuit_modulus failed"));
      }
      
      return result;
    }
  );
}

// ============================================================================
// ECDSA secp256r1 (Phase C)
// ============================================================================

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::ecdsaSecp256r1ComputePublicKey(const std::shared_ptr<ArrayBuffer>& privateKey) {
  std::vector<uint8_t> keyCopy(privateKey->data(), privateKey->data() + privateKey->size());
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [keyCopy = std::move(keyCopy)]() {
      auto result = makeBufferWithSize(64); // Public key = 64 bytes
      
      bool success = bb_ecdsa_r_compute_public_key(
        keyCopy.data(), keyCopy.size(),
        result->data()
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_ecdsa_r_compute_public_key failed"));
      }
      
      return result;
    }
  );
}

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::ecdsaSecp256r1ConstructSignature(const std::shared_ptr<ArrayBuffer>& message,
                                              const std::shared_ptr<ArrayBuffer>& privateKey) {
  std::vector<uint8_t> msgCopy(message->data(), message->data() + message->size());
  std::vector<uint8_t> keyCopy(privateKey->data(), privateKey->data() + privateKey->size());
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [msgCopy = std::move(msgCopy), keyCopy = std::move(keyCopy)]() {
      auto result = makeBufferWithSize(65); // Signature = 65 bytes (r + s + v)
      
      bool success = bb_ecdsa_r_construct_signature(
        msgCopy.data(), msgCopy.size(),
        keyCopy.data(), keyCopy.size(),
        result->data()
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_ecdsa_r_construct_signature failed"));
      }
      
      return result;
    }
  );
}

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::ecdsaSecp256r1RecoverPublicKey(const std::shared_ptr<ArrayBuffer>& message,
                                            const std::shared_ptr<ArrayBuffer>& signature) {
  std::vector<uint8_t> msgCopy(message->data(), message->data() + message->size());
  std::vector<uint8_t> sigCopy(signature->data(), signature->data() + signature->size());
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [msgCopy = std::move(msgCopy), sigCopy = std::move(sigCopy)]() {
      auto result = makeBufferWithSize(64); // Public key = 64 bytes
      
      bool success = bb_ecdsa_r_recover_public_key_from_signature(
        msgCopy.data(), msgCopy.size(),
        sigCopy.data(), sigCopy.size(),
        result->data()
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_ecdsa_r_recover_public_key_from_signature failed"));
      }
      
      return result;
    }
  );
}

std::shared_ptr<Promise<bool>>
HybridBBRN::ecdsaSecp256r1VerifySignature(const std::shared_ptr<ArrayBuffer>& message,
                                           const std::shared_ptr<ArrayBuffer>& publicKey,
                                           const std::shared_ptr<ArrayBuffer>& signature) {
  std::vector<uint8_t> msgCopy(message->data(), message->data() + message->size());
  std::vector<uint8_t> pkCopy(publicKey->data(), publicKey->data() + publicKey->size());
  std::vector<uint8_t> sigCopy(signature->data(), signature->data() + signature->size());
  
  return Promise<bool>::async(
    [msgCopy = std::move(msgCopy),
     pkCopy = std::move(pkCopy),
     sigCopy = std::move(sigCopy)]() {
      return bb_ecdsa_r_verify_signature(
        msgCopy.data(), msgCopy.size(),
        pkCopy.data(), pkCopy.size(),
        sigCopy.data(), sigCopy.size()
      );
    }
  );
}

// ============================================================================
// BN254 Fq Field (Phase C)
// ============================================================================

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::bn254FqSqrt(const std::shared_ptr<ArrayBuffer>& input) {
  std::vector<uint8_t> inputCopy(input->data(), input->data() + input->size());
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [inputCopy = std::move(inputCopy)]() {
      // Output: 1 byte (exists flag) + 32 bytes (Fq)
      auto result = makeBufferWithSize(33);
      
      bool success = bb_bn254_fq_sqrt(
        inputCopy.data(), inputCopy.size(),
        result->data()
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_bn254_fq_sqrt failed"));
      }
      
      return result;
    }
  );
}

// ============================================================================
// BN254 G1 ECC (Phase C)
// ============================================================================

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::eccBn254G1Mul(const std::shared_ptr<ArrayBuffer>& point,
                           const std::shared_ptr<ArrayBuffer>& scalar) {
  std::vector<uint8_t> pointCopy(point->data(), point->data() + point->size());
  std::vector<uint8_t> scalarCopy(scalar->data(), scalar->data() + scalar->size());
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [pointCopy = std::move(pointCopy), scalarCopy = std::move(scalarCopy)]() {
      auto result = makeBufferWithSize(64); // G1 point = 64 bytes
      
      bool success = bb_ecc_bn254_g1_mul(
        pointCopy.data(), pointCopy.size(),
        scalarCopy.data(), scalarCopy.size(),
        result->data()
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_ecc_bn254_g1_mul failed"));
      }
      
      return result;
    }
  );
}

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::eccBn254G1Add(const std::shared_ptr<ArrayBuffer>& pointA,
                           const std::shared_ptr<ArrayBuffer>& pointB) {
  std::vector<uint8_t> aCopy(pointA->data(), pointA->data() + pointA->size());
  std::vector<uint8_t> bCopy(pointB->data(), pointB->data() + pointB->size());
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [aCopy = std::move(aCopy), bCopy = std::move(bCopy)]() {
      auto result = makeBufferWithSize(64); // G1 point = 64 bytes
      
      bool success = bb_ecc_bn254_g1_add(
        aCopy.data(), aCopy.size(),
        bCopy.data(), bCopy.size(),
        result->data()
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_ecc_bn254_g1_add failed"));
      }
      
      return result;
    }
  );
}

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::eccBn254G1Neg(const std::shared_ptr<ArrayBuffer>& point) {
  std::vector<uint8_t> pointCopy(point->data(), point->data() + point->size());
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [pointCopy = std::move(pointCopy)]() {
      auto result = makeBufferWithSize(64); // G1 point = 64 bytes
      
      bool success = bb_ecc_bn254_g1_neg(
        pointCopy.data(), pointCopy.size(),
        result->data()
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_ecc_bn254_g1_neg failed"));
      }
      
      return result;
    }
  );
}

std::shared_ptr<Promise<bool>>
HybridBBRN::eccBn254G1Eq(const std::shared_ptr<ArrayBuffer>& pointA,
                          const std::shared_ptr<ArrayBuffer>& pointB) {
  std::vector<uint8_t> aCopy(pointA->data(), pointA->data() + pointA->size());
  std::vector<uint8_t> bCopy(pointB->data(), pointB->data() + pointB->size());
  
  return Promise<bool>::async(
    [aCopy = std::move(aCopy), bCopy = std::move(bCopy)]() {
      return bb_ecc_bn254_g1_eq(
        aCopy.data(), aCopy.size(),
        bCopy.data(), bCopy.size()
      );
    }
  );
}

std::shared_ptr<Promise<bool>>
HybridBBRN::eccBn254G1IsOnCurve(const std::shared_ptr<ArrayBuffer>& point) {
  std::vector<uint8_t> pointCopy(point->data(), point->data() + point->size());
  
  return Promise<bool>::async(
    [pointCopy = std::move(pointCopy)]() {
      return bb_ecc_bn254_g1_is_on_curve(
        pointCopy.data(), pointCopy.size()
      );
    }
  );
}

// ============================================================================
// BN254 G2 ECC (Phase C)
// ============================================================================

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::eccBn254G2Mul(const std::shared_ptr<ArrayBuffer>& point,
                           const std::shared_ptr<ArrayBuffer>& scalar) {
  std::vector<uint8_t> pointCopy(point->data(), point->data() + point->size());
  std::vector<uint8_t> scalarCopy(scalar->data(), scalar->data() + scalar->size());
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [pointCopy = std::move(pointCopy), scalarCopy = std::move(scalarCopy)]() {
      auto result = makeBufferWithSize(128); // G2 point = 128 bytes
      
      bool success = bb_ecc_bn254_g2_mul(
        pointCopy.data(), pointCopy.size(),
        scalarCopy.data(), scalarCopy.size(),
        result->data()
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_ecc_bn254_g2_mul failed"));
      }
      
      return result;
    }
  );
}

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::eccBn254G2Add(const std::shared_ptr<ArrayBuffer>& pointA,
                           const std::shared_ptr<ArrayBuffer>& pointB) {
  std::vector<uint8_t> aCopy(pointA->data(), pointA->data() + pointA->size());
  std::vector<uint8_t> bCopy(pointB->data(), pointB->data() + pointB->size());
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [aCopy = std::move(aCopy), bCopy = std::move(bCopy)]() {
      auto result = makeBufferWithSize(128); // G2 point = 128 bytes
      
      bool success = bb_ecc_bn254_g2_add(
        aCopy.data(), aCopy.size(),
        bCopy.data(), bCopy.size(),
        result->data()
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_ecc_bn254_g2_add failed"));
      }
      
      return result;
    }
  );
}

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::eccBn254G2Neg(const std::shared_ptr<ArrayBuffer>& point) {
  std::vector<uint8_t> pointCopy(point->data(), point->data() + point->size());
  
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [pointCopy = std::move(pointCopy)]() {
      auto result = makeBufferWithSize(128); // G2 point = 128 bytes
      
      bool success = bb_ecc_bn254_g2_neg(
        pointCopy.data(), pointCopy.size(),
        result->data()
      );
      
      if (!success) {
        throw std::runtime_error(getLastError("bb_ecc_bn254_g2_neg failed"));
      }
      
      return result;
    }
  );
}

std::shared_ptr<Promise<bool>>
HybridBBRN::eccBn254G2Eq(const std::shared_ptr<ArrayBuffer>& pointA,
                          const std::shared_ptr<ArrayBuffer>& pointB) {
  std::vector<uint8_t> aCopy(pointA->data(), pointA->data() + pointA->size());
  std::vector<uint8_t> bCopy(pointB->data(), pointB->data() + pointB->size());
  
  return Promise<bool>::async(
    [aCopy = std::move(aCopy), bCopy = std::move(bCopy)]() {
      return bb_ecc_bn254_g2_eq(
        aCopy.data(), aCopy.size(),
        bCopy.data(), bCopy.size()
      );
    }
  );
}

// ============================================================================
// Standalone Circuit Prove/Verify (UltraHonk)
// ============================================================================

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::circuitProve(const std::shared_ptr<ArrayBuffer>& bytecode,
                         const std::shared_ptr<ArrayBuffer>& witness) {
  std::vector<uint8_t> bCopy(bytecode->data(), bytecode->data() + bytecode->size());
  std::vector<uint8_t> wCopy(witness->data(), witness->data() + witness->size());

  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [bCopy = std::move(bCopy), wCopy = std::move(wCopy)]() -> std::shared_ptr<ArrayBuffer> {
      uint8_t* result = nullptr;
      size_t resultLen = 0;

      bool success = bb_circuit_prove(
        bCopy.data(), bCopy.size(),
        wCopy.data(), wCopy.size(),
        &result, &resultLen
      );

      if (!success) {
        throw std::runtime_error(getLastError("bb_circuit_prove failed"));
      }

      return makeBufferFromRust(result, resultLen);
    }
  );
}

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>
HybridBBRN::circuitProveFlavored(const std::shared_ptr<ArrayBuffer>& bytecode,
                                 const std::shared_ptr<ArrayBuffer>& witness,
                                 const std::string& oracleHashType,
                                 bool disableZk) {
  std::vector<uint8_t> bCopy(bytecode->data(), bytecode->data() + bytecode->size());
  std::vector<uint8_t> wCopy(witness->data(), witness->data() + witness->size());
  uint32_t oracle = (oracleHashType == "keccak") ? 1 : 0;

  return Promise<std::shared_ptr<ArrayBuffer>>::async(
    [bCopy = std::move(bCopy), wCopy = std::move(wCopy), oracle, disableZk]() -> std::shared_ptr<ArrayBuffer> {
      uint8_t* result = nullptr;
      size_t resultLen = 0;

      bool success = bb_circuit_prove_flavored(
        bCopy.data(), bCopy.size(),
        wCopy.data(), wCopy.size(),
        oracle, disableZk,
        &result, &resultLen
      );

      if (!success) {
        throw std::runtime_error(getLastError("bb_circuit_prove_flavored failed"));
      }

      return makeBufferFromRust(result, resultLen);
    }
  );
}

std::shared_ptr<Promise<bool>>
HybridBBRN::circuitVerify(const std::shared_ptr<ArrayBuffer>& vk,
                          const std::shared_ptr<ArrayBuffer>& publicInputs,
                          const std::shared_ptr<ArrayBuffer>& proof) {
  std::vector<uint8_t> vkCopy(vk->data(), vk->data() + vk->size());
  std::vector<uint8_t> piCopy(publicInputs->data(), publicInputs->data() + publicInputs->size());
  std::vector<uint8_t> prCopy(proof->data(), proof->data() + proof->size());

  return Promise<bool>::async(
    [vkCopy = std::move(vkCopy), piCopy = std::move(piCopy), prCopy = std::move(prCopy)]() {
      return bb_circuit_verify(
        vkCopy.data(), vkCopy.size(),
        piCopy.data(), piCopy.size(),
        prCopy.data(), prCopy.size()
      );
    }
  );
}

} // namespace margelo::nitro::bbrn
