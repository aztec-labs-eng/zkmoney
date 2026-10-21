use aztec::protocol::hash::{poseidon2_hash_with_separator, sha256_to_field};

/// Oxide accounts commit to eight passkey slots.
pub global MAX_ACCOUNT_PASSKEYS: u32 = 8;

/// `sha256_to_field("ALPHA_KEY")`, pinned equal to oxide's `DOM_SEP__PASSKEY_IMMUTABLES`.
pub global DOM_SEP__PASSKEY_IMMUTABLES: Field =
    0xd8495d95c87d89027e5766fbedd796b4e6da2d3a6f13b99b55bc182177530c;
/// `sha256_to_field("ALPHA_KEYS")`, pinned equal to oxide's `DOM_SEP__PASSKEY_SET_IMMUTABLES`.
pub global DOM_SEP__PASSKEY_SET_IMMUTABLES: Field =
    0x2b4d0c08148783033eb8ecf21f84cd7a0855df337cae09709fb65b46efdbdf;

pub fn pack_bytes_to_field(bytes: [u8; 32], offset: u32) -> Field {
    let mut acc: Field = 0;
    for i in 0..16 {
        acc = acc * 256 + bytes[offset + i] as Field;
    }
    acc
}

/// The hash of one passkey, which fills one slot of the set.
pub fn compute_passkey_hash(pub_key_x: [u8; 32], pub_key_y: [u8; 32]) -> Field {
    poseidon2_hash_with_separator(
        [
            pack_bytes_to_field(pub_key_x, 0),
            pack_bytes_to_field(pub_key_x, 16),
            pack_bytes_to_field(pub_key_y, 0),
            pack_bytes_to_field(pub_key_y, 16),
        ],
        DOM_SEP__PASSKEY_IMMUTABLES,
    )
}

/// The account's `immutables_hash`: the commitment of its passkey set.
pub fn compute_passkey_set_immutables_hash(slots: [Field; MAX_ACCOUNT_PASSKEYS]) -> Field {
    poseidon2_hash_with_separator(slots, DOM_SEP__PASSKEY_SET_IMMUTABLES)
}

/// Whether `passkey_hash` fills a slot. Zero never matches, so padding admits no key.
pub fn passkey_set_contains(slots: [Field; MAX_ACCOUNT_PASSKEYS], passkey_hash: Field) -> bool {
    let mut found = false;
    for i in 0..MAX_ACCOUNT_PASSKEYS {
        found = found | (slots[i] == passkey_hash);
    }
    found & (passkey_hash != 0)
}

// x[i] = i + 1, y[i] = 0xff - i. Shared with the SDK parity test.
#[test]
fn singleton_set_matches_oxide() {
    assert_eq(DOM_SEP__PASSKEY_IMMUTABLES, sha256_to_field("ALPHA_KEY".as_bytes()));
    assert_eq(DOM_SEP__PASSKEY_SET_IMMUTABLES, sha256_to_field("ALPHA_KEYS".as_bytes()));
    let mut x: [u8; 32] = [0; 32];
    let mut y: [u8; 32] = [0; 32];
    for i in 0..32 {
        x[i] = i as u8 + 1;
        y[i] = 0xff - i as u8;
    }
    let mut slots: [Field; MAX_ACCOUNT_PASSKEYS] = [0; MAX_ACCOUNT_PASSKEYS];
    slots[0] = compute_passkey_hash(x, y);
    assert_eq(slots[0], 0x1fe0fbf8537e7fe1fc8c28921a3b5c8c75452fa4550a27d1234ecd835e492e0f);
    assert_eq(
        compute_passkey_set_immutables_hash(slots),
        0x2b26bbaa93a12de1cf583828e2668c7f889da325cf98385e66390859a1c14d6b,
    );
    assert(passkey_set_contains(slots, slots[0]));
    assert(!passkey_set_contains(slots, slots[0] + 1));
    assert(!passkey_set_contains(slots, 0));
}
