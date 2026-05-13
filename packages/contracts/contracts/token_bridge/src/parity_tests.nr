// Phase A.1 RED -- Noir parity tests against oxide hash outputs.
//
// AUTO-GENERATED from packages/l1-bridge/test/oxide-parity.vectors.json by
// scripts/gen-parity-tests.mjs. Do not edit by hand -- re-run the generator.
//
// Each test calls one obsidion hash helper on the input vector and asserts the
// output equals the oxide-computed expected value baked into the JSON fixture.
//
// Wrappers below adapt obsidion's current API (nonce-bearing
// compute_stealth_recipient_hash) onto the oxide-shaped target API (no nonce).
// Phase A.2 GREEN deletes the wrappers and tests call the refactored helpers
// directly.

use aztec::protocol::{
    address::{AztecAddress, EthAddress},
    traits::FromField,
};

use crate::content_hash::{
    compute_stealth_recipient_hash, compute_stealth_tag, get_claim_content_hash,
    get_register_signer_content_hash, get_withdraw_content_hash,
};


// ---------------------------------------------------------------------------
// Vector -- all-zero
// ---------------------------------------------------------------------------

#[test]
fn parity_stealth_tag_all_zero() {
    let secret: Field = 0x0;
    let recipient = AztecAddress::from_field(0x0000000000000000000000000000000000000000000000000000000000000000);
    let got = compute_stealth_tag(secret, recipient);
    assert(got == 0x00f5a5fd42d16a20302798ef6ed309979b43003d2320d9f0e8ea9831a92759fb);
}

#[test]
fn parity_recipient_hash_all_zero() {
    let secret: Field = 0x0;
    let recipient = AztecAddress::from_field(0x0000000000000000000000000000000000000000000000000000000000000000);
    let portal = EthAddress::from_field(0x0000000000000000000000000000000000000000);
    let l1_chain_id: Field = 0x0;
    let got = compute_stealth_recipient_hash(secret, recipient, portal, l1_chain_id);
    assert(got == 0x0077adac31ebe52b0df629c303faf3c9d9f7db83ecc0a7efaa258456b370b675);
}

#[test]
fn parity_claim_all_zero() {
    let recipient_hash: Field = 0x0077adac31ebe52b0df629c303faf3c9d9f7db83ecc0a7efaa258456b370b675;
    let amount: u128 = 0x0;
    let got = get_claim_content_hash(recipient_hash, amount);
    assert(got == 0x002593d16112757699dd8481ee3afda526c8f57b90701463a427949a0fd912ce);
}

#[test]
fn parity_withdraw_all_zero() {
    let l1_recipient = EthAddress::from_field(0x0000000000000000000000000000000000000000);
    let amount: u128 = 0x0;
    let got = get_withdraw_content_hash(l1_recipient, amount);
    assert(got == 0x00fe7a5f87d4eb77b1e5d113be4f900c453c1b63d0dfeee2ae3f8f1e4f418971);
}

#[test]
fn parity_register_signer_all_zero() {
    let tee = EthAddress::from_field(0x0000000000000000000000000000000000000000);
    let pub_key_x: Field = 0x0;
    let pub_key_y: Field = 0x0;
    let got = get_register_signer_content_hash(tee, pub_key_x, pub_key_y);
    assert(got == 0x00f89da24631c899cec7986921c116124ef2bc211765db9997712bf70a76287a);
}

// ---------------------------------------------------------------------------
// Vector -- sandbox-baseline
// ---------------------------------------------------------------------------

#[test]
fn parity_stealth_tag_sandbox_baseline() {
    let secret: Field = 0x42;
    let recipient = AztecAddress::from_field(0x0000000000000000000000000000000000000000000000001234567890abcdef);
    let got = compute_stealth_tag(secret, recipient);
    assert(got == 0x003b1ac8e60f514eea6f04d18f4180de18aabb3aa12b3a044d9c04d7f9ef51a5);
}

#[test]
fn parity_recipient_hash_sandbox_baseline() {
    let secret: Field = 0x42;
    let recipient = AztecAddress::from_field(0x0000000000000000000000000000000000000000000000001234567890abcdef);
    let portal = EthAddress::from_field(0x1111111111111111111111111111111111111111);
    let l1_chain_id: Field = 0x7a69;
    let got = compute_stealth_recipient_hash(secret, recipient, portal, l1_chain_id);
    assert(got == 0x000898eff562bc63c2acd55244cc8be0089fd7d6627e4a20e9a9e5d1e9c06894);
}

#[test]
fn parity_claim_sandbox_baseline() {
    let recipient_hash: Field = 0x000898eff562bc63c2acd55244cc8be0089fd7d6627e4a20e9a9e5d1e9c06894;
    let amount: u128 = 0xde0b6b3a7640000;
    let got = get_claim_content_hash(recipient_hash, amount);
    assert(got == 0x009e732d25c2ed931bbdf118aaa46351fcd13b668d26a354c674add14ae67c46);
}

#[test]
fn parity_withdraw_sandbox_baseline() {
    let l1_recipient = EthAddress::from_field(0x2222222222222222222222222222222222222222);
    let amount: u128 = 0xde0b6b3a7640000;
    let got = get_withdraw_content_hash(l1_recipient, amount);
    assert(got == 0x0079f958ef21530fea4c0d687a187c7cc70d2f0ed464975ac65236e11d0b4eb3);
}

#[test]
fn parity_register_signer_sandbox_baseline() {
    let tee = EthAddress::from_field(0x3333333333333333333333333333333333333333);
    let pub_key_x: Field = 0xa0a0a0;
    let pub_key_y: Field = 0xb0b0b0;
    let got = get_register_signer_content_hash(tee, pub_key_x, pub_key_y);
    assert(got == 0x00aa9984ef44bf72485b432f281edad8a39e549026b80c7dfb1612aaf2e4d126);
}

// ---------------------------------------------------------------------------
// Vector -- testnet-baseline
// ---------------------------------------------------------------------------

#[test]
fn parity_stealth_tag_testnet_baseline() {
    let secret: Field = 0xdeadbeef;
    let recipient = AztecAddress::from_field(0x0000000000000000000000000000000000000000000000000000cafebabe1234);
    let got = compute_stealth_tag(secret, recipient);
    assert(got == 0x00a074c4be3daf10f2de8dc5c847c649058eb89f8fb96b2913b8cd94205a5f25);
}

#[test]
fn parity_recipient_hash_testnet_baseline() {
    let secret: Field = 0xdeadbeef;
    let recipient = AztecAddress::from_field(0x0000000000000000000000000000000000000000000000000000cafebabe1234);
    let portal = EthAddress::from_field(0x4242424242424242424242424242424242424242);
    let l1_chain_id: Field = 0xaa36a7;
    let got = compute_stealth_recipient_hash(secret, recipient, portal, l1_chain_id);
    assert(got == 0x005e15601f7ba0b09a35c966199115f8cbb7a7f8c556758ebb37c6a4798cb8a7);
}

#[test]
fn parity_claim_testnet_baseline() {
    let recipient_hash: Field = 0x005e15601f7ba0b09a35c966199115f8cbb7a7f8c556758ebb37c6a4798cb8a7;
    let amount: u128 = 0x75bcd15;
    let got = get_claim_content_hash(recipient_hash, amount);
    assert(got == 0x0085d8805489ee144850bc5f8a802ec2260ed0985a64a7bdc5597c54649d5429);
}

#[test]
fn parity_withdraw_testnet_baseline() {
    let l1_recipient = EthAddress::from_field(0x5252525252525252525252525252525252525252);
    let amount: u128 = 0x75bcd15;
    let got = get_withdraw_content_hash(l1_recipient, amount);
    assert(got == 0x0017e37f021da46f7bd327bff6fa78c50818f8c50b2e85cdc3af6e6616690ee2);
}

#[test]
fn parity_register_signer_testnet_baseline() {
    let tee = EthAddress::from_field(0x6262626262626262626262626262626262626262);
    let pub_key_x: Field = 0x7777777777777777;
    let pub_key_y: Field = 0x8888888888888888;
    let got = get_register_signer_content_hash(tee, pub_key_x, pub_key_y);
    assert(got == 0x0050e12a9d41991ff8c310516c66701ef4be96ef59c7804ecff29bf58331577e);
}

// ---------------------------------------------------------------------------
// Vector -- mainnet-baseline
// ---------------------------------------------------------------------------

#[test]
fn parity_stealth_tag_mainnet_baseline() {
    let secret: Field = 0xfeedfacecafebeef;
    let recipient = AztecAddress::from_field(0x000000000000000000000000000000000000000000000000abcdef0123456789);
    let got = compute_stealth_tag(secret, recipient);
    assert(got == 0x0079ae152f0331f2742bb6d5711124885de0de29f84b0d47929606a6c497e605);
}

#[test]
fn parity_recipient_hash_mainnet_baseline() {
    let secret: Field = 0xfeedfacecafebeef;
    let recipient = AztecAddress::from_field(0x000000000000000000000000000000000000000000000000abcdef0123456789);
    let portal = EthAddress::from_field(0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2);
    let l1_chain_id: Field = 0x1;
    let got = compute_stealth_recipient_hash(secret, recipient, portal, l1_chain_id);
    assert(got == 0x00c38e6585cc90af726771c570045b61136f05ecbc01b4c9b3233a518cddf504);
}

#[test]
fn parity_claim_mainnet_baseline() {
    let recipient_hash: Field = 0x00c38e6585cc90af726771c570045b61136f05ecbc01b4c9b3233a518cddf504;
    let amount: u128 = 0x3e8;
    let got = get_claim_content_hash(recipient_hash, amount);
    assert(got == 0x0033b7f623fb7cf16dd534e74072eeb31bb07e2e53dea84b406e943acb0f22c0);
}

#[test]
fn parity_withdraw_mainnet_baseline() {
    let l1_recipient = EthAddress::from_field(0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48);
    let amount: u128 = 0x3e8;
    let got = get_withdraw_content_hash(l1_recipient, amount);
    assert(got == 0x001da6447b4e020e307ff55f434cc501788691639cc1ff7926f1bfa6ab94a94c);
}

#[test]
fn parity_register_signer_mainnet_baseline() {
    let tee = EthAddress::from_field(0xdac17f958d2ee523a2206206994597c13d831ec7);
    let pub_key_x: Field = 0xffffffffffffffffffffffffffffffff;
    let pub_key_y: Field = 0x1;
    let got = get_register_signer_content_hash(tee, pub_key_x, pub_key_y);
    assert(got == 0x005d2fd0209ec338b2e975b2397899e7175adc1c9c0e163607e8c92cdfd42151);
}

// ---------------------------------------------------------------------------
// Vector -- max-u128-amount
// ---------------------------------------------------------------------------

#[test]
fn parity_stealth_tag_max_u128_amount() {
    let secret: Field = 0x1;
    let recipient = AztecAddress::from_field(0x0000000000000000000000000000000000000000000000000000000000000002);
    let got = compute_stealth_tag(secret, recipient);
    assert(got == 0x00d6ba9329f8932c12192b37849f772104d20048f76434a3290512d9d814e411);
}

#[test]
fn parity_recipient_hash_max_u128_amount() {
    let secret: Field = 0x1;
    let recipient = AztecAddress::from_field(0x0000000000000000000000000000000000000000000000000000000000000002);
    let portal = EthAddress::from_field(0x0000000000000000000000000000000000000001);
    let l1_chain_id: Field = 0x4268;
    let got = compute_stealth_recipient_hash(secret, recipient, portal, l1_chain_id);
    assert(got == 0x008e7954b8038c4327b7750114ec41732aedf5f49808692708f1ecc847b45d9e);
}

#[test]
fn parity_claim_max_u128_amount() {
    let recipient_hash: Field = 0x008e7954b8038c4327b7750114ec41732aedf5f49808692708f1ecc847b45d9e;
    let amount: u128 = 0xffffffffffffffffffffffffffffffff;
    let got = get_claim_content_hash(recipient_hash, amount);
    assert(got == 0x005d1f53bd6e9f23fcd2762c9b61168963fdd8b0009ebbfa494906c054a3d964);
}

#[test]
fn parity_withdraw_max_u128_amount() {
    let l1_recipient = EthAddress::from_field(0xffffffffffffffffffffffffffffffffffffffff);
    let amount: u128 = 0xffffffffffffffffffffffffffffffff;
    let got = get_withdraw_content_hash(l1_recipient, amount);
    assert(got == 0x00a8a9be87e0bd56ce45ed266f14ad06e10cdd5abe75d8b862549d04a0454c8c);
}

#[test]
fn parity_register_signer_max_u128_amount() {
    let tee = EthAddress::from_field(0x0000000000000000000000000000000000000002);
    let pub_key_x: Field = 0x0;
    let pub_key_y: Field = 0x0;
    let got = get_register_signer_content_hash(tee, pub_key_x, pub_key_y);
    assert(got == 0x005d49547a81e320da369a094730640bc1a9ea4c26591f86262049218c914378);
}

// ---------------------------------------------------------------------------
// Vector -- high-fr-fields
// ---------------------------------------------------------------------------

#[test]
fn parity_stealth_tag_high_fr_fields() {
    let secret: Field = 0x3ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff;
    let recipient = AztecAddress::from_field(0x03fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff9);
    let got = compute_stealth_tag(secret, recipient);
    assert(got == 0x006dffc673b463cf8a0dfdd2d24e7aabc36d017dd71bbc293acdb8d48cab48f1);
}

#[test]
fn parity_recipient_hash_high_fr_fields() {
    let secret: Field = 0x3ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff;
    let recipient = AztecAddress::from_field(0x03fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff9);
    let portal = EthAddress::from_field(0xffffffffffffffffffffffffffffffffffffffff);
    let l1_chain_id: Field = 0xffffffffffffffff;
    let got = compute_stealth_recipient_hash(secret, recipient, portal, l1_chain_id);
    assert(got == 0x008c930f18025257736a8af56f4fb9a2c961a65b8b9bdd725a0354db849ce126);
}

#[test]
fn parity_claim_high_fr_fields() {
    let recipient_hash: Field = 0x008c930f18025257736a8af56f4fb9a2c961a65b8b9bdd725a0354db849ce126;
    let amount: u128 = 0x2a;
    let got = get_claim_content_hash(recipient_hash, amount);
    assert(got == 0x00712cda20993357877bce3df21aad87aa09bd30e803aa42cf4bcb7936e62fb9);
}

#[test]
fn parity_withdraw_high_fr_fields() {
    let l1_recipient = EthAddress::from_field(0xffffffffffffffffffffffffffffffffffffffff);
    let amount: u128 = 0x2a;
    let got = get_withdraw_content_hash(l1_recipient, amount);
    assert(got == 0x00d7056db2938b025e95deb607fbf753667ffc5eccd97108b30b13db137dbae0);
}

#[test]
fn parity_register_signer_high_fr_fields() {
    let tee = EthAddress::from_field(0xffffffffffffffffffffffffffffffffffffffff);
    let pub_key_x: Field = 0x3fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffd;
    let pub_key_y: Field = 0x3fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffb;
    let got = get_register_signer_content_hash(tee, pub_key_x, pub_key_y);
    assert(got == 0x0077c2dcfb1523ddd6b72fa64ea4c980a21756cc6056ada8742d3ad3bb062693);
}

// ---------------------------------------------------------------------------
// Vector -- small-amounts
// ---------------------------------------------------------------------------

#[test]
fn parity_stealth_tag_small_amounts() {
    let secret: Field = 0xabc;
    let recipient = AztecAddress::from_field(0x0000000000000000000000000000000000000000000000000000000000000def);
    let got = compute_stealth_tag(secret, recipient);
    assert(got == 0x0083590b2358dda2fbf4509e6474e5ff1c742d89b9ca4271e9c39aa603d145f7);
}

#[test]
fn parity_recipient_hash_small_amounts() {
    let secret: Field = 0xabc;
    let recipient = AztecAddress::from_field(0x0000000000000000000000000000000000000000000000000000000000000def);
    let portal = EthAddress::from_field(0x000000000000000000000000000000000000beef);
    let l1_chain_id: Field = 0x7a69;
    let got = compute_stealth_recipient_hash(secret, recipient, portal, l1_chain_id);
    assert(got == 0x0054bf2134b0853009ba30bcdd3f4e9f69aa06171e0cdfda6fc06954351b2d41);
}

#[test]
fn parity_claim_small_amounts() {
    let recipient_hash: Field = 0x0054bf2134b0853009ba30bcdd3f4e9f69aa06171e0cdfda6fc06954351b2d41;
    let amount: u128 = 0x1;
    let got = get_claim_content_hash(recipient_hash, amount);
    assert(got == 0x00e86342eaddd56fe36a442d77c0e8d690ccb50e41c73f5b299bc04dc1843f09);
}

#[test]
fn parity_withdraw_small_amounts() {
    let l1_recipient = EthAddress::from_field(0x000000000000000000000000000000000000cafe);
    let amount: u128 = 0x1;
    let got = get_withdraw_content_hash(l1_recipient, amount);
    assert(got == 0x009a1587361851a0010889ccfd8866ac003410c6890e53e82858ac97958c1a51);
}

#[test]
fn parity_register_signer_small_amounts() {
    let tee = EthAddress::from_field(0x000000000000000000000000000000000000babe);
    let pub_key_x: Field = 0x1;
    let pub_key_y: Field = 0x2;
    let got = get_register_signer_content_hash(tee, pub_key_x, pub_key_y);
    assert(got == 0x00e8da642e7524913ce3ddf12af9e69897f375181131d8db441ee4a03793be86);
}

// ---------------------------------------------------------------------------
// Vector -- incrementing-bytes
// ---------------------------------------------------------------------------

#[test]
fn parity_stealth_tag_incrementing_bytes() {
    let secret: Field = 0x102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20;
    let recipient = AztecAddress::from_field(0x2122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f40);
    let got = compute_stealth_tag(secret, recipient);
    assert(got == 0x0020a7ec84684f7fe124cb3727d049734ab0b7da2f52fcafbcef989ecfd91e87);
}

#[test]
fn parity_recipient_hash_incrementing_bytes() {
    let secret: Field = 0x102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20;
    let recipient = AztecAddress::from_field(0x2122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f40);
    let portal = EthAddress::from_field(0x4142434445464748494a4b4c4d4e4f5051525354);
    let l1_chain_id: Field = 0x55565758595a5b5c5d5e5f60;
    let got = compute_stealth_recipient_hash(secret, recipient, portal, l1_chain_id);
    assert(got == 0x001d1bb45e442e8171e0b08f4b59747adf5ce2172e6690c5941be6727a71cc95);
}

#[test]
fn parity_claim_incrementing_bytes() {
    let recipient_hash: Field = 0x001d1bb45e442e8171e0b08f4b59747adf5ce2172e6690c5941be6727a71cc95;
    let amount: u128 = 0x6162636465666768696a6b6c6d6e6f70;
    let got = get_claim_content_hash(recipient_hash, amount);
    assert(got == 0x005dec8c9e5de418003d7baf214c6ca3cb36313914cbac35cfe7b6cdd3d8f679);
}

#[test]
fn parity_withdraw_incrementing_bytes() {
    let l1_recipient = EthAddress::from_field(0x71727374757677787980818283848586878889a0);
    let amount: u128 = 0x6162636465666768696a6b6c6d6e6f70;
    let got = get_withdraw_content_hash(l1_recipient, amount);
    assert(got == 0x002676faf41beefb32b7ff362d191d67f530e273c5a8c44cd086fb125359c4e6);
}

#[test]
fn parity_register_signer_incrementing_bytes() {
    let tee = EthAddress::from_field(0xa1a2a3a4a5a6a7a8a9aaabacadaeafb0b1b2b3b4);
    let pub_key_x: Field = 0x5060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f2021222324;
    let pub_key_y: Field = 0x2526272829303132333435363738393a3b3c3d3e3f404142434445464748494a;
    let got = get_register_signer_content_hash(tee, pub_key_x, pub_key_y);
    assert(got == 0x009b4bfb2277c73021a49ed82de9c5e892c008eb997c7e30e93806c36c7b6ae4);
}

// ---------------------------------------------------------------------------
// Vector -- single-bit-secret
// ---------------------------------------------------------------------------

#[test]
fn parity_stealth_tag_single_bit_secret() {
    let secret: Field = 0x100000000000000000000000000000000000000000000000000;
    let recipient = AztecAddress::from_field(0x0000000000000000000000000000000000000010000000000000000000000000);
    let got = compute_stealth_tag(secret, recipient);
    assert(got == 0x0052e1c75c42985aeff90b19d788f96aa1255fccc9b72d197dcb481b5ed4ce9d);
}

#[test]
fn parity_recipient_hash_single_bit_secret() {
    let secret: Field = 0x100000000000000000000000000000000000000000000000000;
    let recipient = AztecAddress::from_field(0x0000000000000000000000000000000000000010000000000000000000000000);
    let portal = EthAddress::from_field(0x00000000000000000000000000000000deadbeef);
    let l1_chain_id: Field = 0x14a34;
    let got = compute_stealth_recipient_hash(secret, recipient, portal, l1_chain_id);
    assert(got == 0x00c8dbb77badb4fc8538dc23d6ba767a5fa655b84c0d3bc258e2d26628ce25a3);
}

#[test]
fn parity_claim_single_bit_secret() {
    let recipient_hash: Field = 0x00c8dbb77badb4fc8538dc23d6ba767a5fa655b84c0d3bc258e2d26628ce25a3;
    let amount: u128 = 0x10000000000000000;
    let got = get_claim_content_hash(recipient_hash, amount);
    assert(got == 0x0005f162a92906d3c68afc3260769e38c22bdcf605b6289c31c7c10bfb8b9054);
}

#[test]
fn parity_withdraw_single_bit_secret() {
    let l1_recipient = EthAddress::from_field(0x0000000000000000000000000000000feedface0);
    let amount: u128 = 0x10000000000000000;
    let got = get_withdraw_content_hash(l1_recipient, amount);
    assert(got == 0x00a8ec3cba8009b1ed15d228693ea291b7a8d8c219198ecab9ec79f521381849);
}

#[test]
fn parity_register_signer_single_bit_secret() {
    let tee = EthAddress::from_field(0x000000000000000000000000000000000badc0de);
    let pub_key_x: Field = 0x100000000000000000000000000000000;
    let pub_key_y: Field = 0x100000000;
    let got = get_register_signer_content_hash(tee, pub_key_x, pub_key_y);
    assert(got == 0x00a70f975d3ae4ff7e5909f5de063fc0234333c83b5fad37d982695b37c5b156);
}

// ---------------------------------------------------------------------------
// Vector -- alternating-bytes
// ---------------------------------------------------------------------------

#[test]
fn parity_stealth_tag_alternating_bytes() {
    let secret: Field = 0x2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a;
    let recipient = AztecAddress::from_field(0x1515151515151515151515151515151515151515151515151515151515151515);
    let got = compute_stealth_tag(secret, recipient);
    assert(got == 0x000df3f112e26a7966f74123284c47bfc9a8ba0eb5023ba571b3e9e93940a55b);
}

#[test]
fn parity_recipient_hash_alternating_bytes() {
    let secret: Field = 0x2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a;
    let recipient = AztecAddress::from_field(0x1515151515151515151515151515151515151515151515151515151515151515);
    let portal = EthAddress::from_field(0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa);
    let l1_chain_id: Field = 0xaaaaaaaaaaaaaaaa;
    let got = compute_stealth_recipient_hash(secret, recipient, portal, l1_chain_id);
    assert(got == 0x00e4d669e8ca069f0dd287e7ea38150f2275f9bb88b96be209a2e5e361fa0535);
}

#[test]
fn parity_claim_alternating_bytes() {
    let recipient_hash: Field = 0x00e4d669e8ca069f0dd287e7ea38150f2275f9bb88b96be209a2e5e361fa0535;
    let amount: u128 = 0x55555555555555555555555555555555;
    let got = get_claim_content_hash(recipient_hash, amount);
    assert(got == 0x00436d06a58adad05efbfad1e13f4a6b140457ed5f5cebe3140e8676200344f6);
}

#[test]
fn parity_withdraw_alternating_bytes() {
    let l1_recipient = EthAddress::from_field(0x5555555555555555555555555555555555555555);
    let amount: u128 = 0x55555555555555555555555555555555;
    let got = get_withdraw_content_hash(l1_recipient, amount);
    assert(got == 0x002fbea36e3fc55a67bbd105dac8ed0a2129613cc255dc6146da23fcdb846ec3);
}

#[test]
fn parity_register_signer_alternating_bytes() {
    let tee = EthAddress::from_field(0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa);
    let pub_key_x: Field = 0x1515151515151515151515151515151515151515151515151515151515151515;
    let pub_key_y: Field = 0x2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a;
    let got = get_register_signer_content_hash(tee, pub_key_x, pub_key_y);
    assert(got == 0x00c194d0250543b01419fa877e2459c8b4d9f6cc0f954d3b7d1aa29c3d71b6c4);
}
