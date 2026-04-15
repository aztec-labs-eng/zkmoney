/// Utility functions vendored from zkpassport/circuits utils library.

use poseidon::poseidon2::Poseidon2;

/// Find the first occurrence of `needle` in `haystack`.
/// Returns HAYSTACK_SIZE if not found.
pub fn find_subarray_index<let NEEDLE_SIZE: u32, let HAYSTACK_SIZE: u32>(
    needle: [u8; NEEDLE_SIZE],
    haystack: [u8; HAYSTACK_SIZE],
) -> u32 {
    find_subarray_index_after_index(needle, haystack, 0)
}

/// Find the first occurrence of `needle` in `haystack` starting from `start_index`.
/// Returns HAYSTACK_SIZE if not found.
pub fn find_subarray_index_after_index<let NEEDLE_SIZE: u32, let HAYSTACK_SIZE: u32>(
    needle: [u8; NEEDLE_SIZE],
    haystack: [u8; HAYSTACK_SIZE],
    start_index: u32,
) -> u32 {
    let mut found_index: u32 = HAYSTACK_SIZE;
    let mut found = false;
    for i in 0..HAYSTACK_SIZE {
        if (i >= start_index) & !found & (i + NEEDLE_SIZE <= HAYSTACK_SIZE) {
            let mut matches = true;
            for j in 0..NEEDLE_SIZE {
                if haystack[i + j] != needle[j] {
                    matches = false;
                }
            }
            if matches {
                found_index = i;
                found = true;
            }
        }
    }
    found_index
}

/// Extract a fixed-size slice from an array at a given offset.
pub fn get_array_slice<let N: u32, let M: u32>(arr: [u8; N], offset: u32) -> [u8; M] {
    let mut result = [0u8; M];
    for i in 0..M {
        result[i] = arr[offset + i];
    }
    result
}

/// Verify that all bytes beyond `len` are zero.
pub fn check_zero_padding<let N: u32>(arr: [u8; N], len: u32) {
    for i in 0..N {
        if i >= len {
            assert(arr[i] == 0, "Non-zero padding found");
        }
    }
}

/// Hash a byte array using Poseidon2 with little-endian field packing.
/// Packs bytes into 31-byte chunks as field elements, then hashes.
pub fn poseidon2_hash_packed<let N: u32>(data: [u8; N], data_len: u32) -> Field {
    // Pack bytes into field elements (31 bytes per field, little-endian)
    let FIELDS_NEEDED: u32 = (N + 30) / 31;
    let mut fields: [Field; (N + 30) / 31] = [0; (N + 30) / 31];
    for i in 0..FIELDS_NEEDED {
        let mut field_val: Field = 0;
        for j in 0..31 {
            let byte_idx = i * 31 + j;
            if byte_idx < data_len {
                field_val = field_val + (data[byte_idx] as Field) * pow_256(j);
            }
        }
        fields[i] = field_val;
    }
    Poseidon2::hash(fields, FIELDS_NEEDED)
}

/// Compute 256^exp as a Field.
fn pow_256(exp: u32) -> Field {
    let mut result: Field = 1;
    for _ in 0..exp {
        result = result * 256;
    }
    result
}

/// Parse ASN.1 DER element length from the start of a TLV structure.
/// Returns the total length including tag and length bytes.
/// UNCONSTRAINED - used only to determine hash input length;
/// soundness comes from the signature verification over the hash.
pub unconstrained fn unsafe_get_asn1_element_length<let N: u32>(data: [u8; N]) -> u32 {
    let mut offset: u32 = 1; // Skip tag byte
    let length_byte = data[offset];
    offset += 1;

    let mut content_length: u32 = 0;
    if (length_byte & 0x80) == 0 {
        // Short form: length is directly in the byte
        content_length = length_byte as u32;
    } else {
        // Long form: number of subsequent length bytes
        let num_length_bytes = (length_byte & 0x7f) as u32;
        for i in 0..4 {
            if i < num_length_bytes {
                content_length = (content_length << 8) | (data[offset + i] as u32);
            }
        }
        offset += num_length_bytes;
    }
    offset + content_length
}
