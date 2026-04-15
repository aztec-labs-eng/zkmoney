use aztec::protocol::hash::poseidon2_hash_with_separator;

pub global DOM_SEP__ALPHA_KEY_ID: Field = 0x414c5048415f4b4559; // "ALPHA_KEY" in hex

pub fn pack_bytes_to_field(bytes: [u8; 32], offset: u32) -> Field {
    let mut acc: Field = 0;
    for i in 0..16 {
        acc = acc * 256 + bytes[offset + i] as Field;
    }
    acc
}

pub fn compute_key_id(pub_key_x: [u8; 32], pub_key_y: [u8; 32]) -> Field {
    poseidon2_hash_with_separator(
        [
            pack_bytes_to_field(pub_key_x, 0),
            pack_bytes_to_field(pub_key_x, 16),
            pack_bytes_to_field(pub_key_y, 0),
            pack_bytes_to_field(pub_key_y, 16),
        ],
        DOM_SEP__ALPHA_KEY_ID,
    )
}
