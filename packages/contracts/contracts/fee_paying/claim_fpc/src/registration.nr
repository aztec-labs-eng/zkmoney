use aztec::protocol::hash::sha256_to_field;

/// NamePortal hashes the packed bootstrap address and registered name.
pub fn name_ownership_content_hash(bootstrap: [u8; 20], name_hash: [u8; 32]) -> Field {
    let mut preimage: [u8; 52] = [0; 52];
    for i in 0..20 {
        preimage[i] = bootstrap[i];
    }
    for i in 0..32 {
        preimage[20 + i] = name_hash[i];
    }
    sha256_to_field(preimage)
}

// -- tests -------------------------------------------------------------------

/// Same fixture as packages/sdk/test/services/registrationMessage.test.ts.
global PINNED_OWNER: [u8; 20] = [
    0x0e, 0xad, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xbe, 0xe0,
];
global PINNED_NAME_HASH: [u8; 32] = [
    0x0d, 0xa1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0x1e, 0x55,
];

#[test]
fn content_hash_matches_the_typescript_mirror() {
    assert_eq(
        name_ownership_content_hash(PINNED_OWNER, PINNED_NAME_HASH),
        0x00430fd1ec5d12a2bc57833acc01e9d48e7127e07fc06e6eaebfd92b5885eb4b,
    );
}

#[test]
fn the_content_binds_both_the_owner_and_the_name() {
    let pinned = name_ownership_content_hash(PINNED_OWNER, PINNED_NAME_HASH);
    assert(name_ownership_content_hash([0x11; 20], PINNED_NAME_HASH) != pinned);
    assert(name_ownership_content_hash(PINNED_OWNER, [0x22; 32]) != pinned);
}
