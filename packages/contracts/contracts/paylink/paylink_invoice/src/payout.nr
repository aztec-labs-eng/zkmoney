//! Bridge's signed transfer as `circuits/payoutAttest` publishes it, and the capsule its proof and
//! key ride in.

use aztec::{oracle::capsules, protocol::{address::{AztecAddress, EthAddress}, traits::FromField}};
use invoice_claim::recursion::{LEAF_PROOF_SIZE, VKEY_SIZE};
use poseidon::poseidon2::Poseidon2;

/// `PayoutClaim`'s public inputs, in declaration order.
pub global PAYOUT_FIELDS: u32 = 13;

/// Above every slot `invoice_escrow::hint` reads.
pub global PAYOUT_CAPSULE_SLOT: Field = 0x20000;
global PAYOUT_CAPSULE_FIELDS: u32 = VKEY_SIZE + LEAF_PROOF_SIZE;

pub struct Payout {
    pub bridge_key_hash: Field,
    pub iban_hash: Field,
    pub deposit_address_len: Field,
    pub deposit_address: [Field; 3],
    pub commitment: Field,
    pub destination_minor: Field,
    pub destination_currency: Field,
    pub source_amount: Field,
    pub source_currency: Field,
    pub source_rail: Field,
}

pub fn read(fields: [Field; PAYOUT_FIELDS]) -> Payout {
    Payout {
        bridge_key_hash: fields[0],
        iban_hash: fields[1],
        deposit_address_len: fields[2],
        deposit_address: [fields[3], fields[4], fields[5]],
        commitment: fields[7],
        destination_minor: fields[8],
        destination_currency: fields[9],
        source_amount: fields[10],
        source_currency: fields[11],
        source_rail: fields[12],
    }
}

/// The payout key, then its proof. The caller holds the key to its commitment and verifies the
/// proof against it, so a wrong hint has no witness.
pub unconstrained fn payout_slot(
    escrow: AztecAddress,
) -> ([Field; VKEY_SIZE], [Field; LEAF_PROOF_SIZE]) {
    let flat: [Field; PAYOUT_CAPSULE_FIELDS] =
        capsules::load(escrow, PAYOUT_CAPSULE_SLOT, AztecAddress::zero()).unwrap();
    let mut vk = [0; VKEY_SIZE];
    let mut proof = [0; LEAF_PROOF_SIZE];
    for i in 0..VKEY_SIZE {
        vk[i] = flat[i];
    }
    for i in 0..LEAF_PROOF_SIZE {
        proof[i] = flat[VKEY_SIZE + i];
    }
    (vk, proof)
}

/// `payoutAttest::hash::separator`: an ASCII tag packed little-endian into one field.
fn separator<let N: u32>(tag: [u8; N]) -> Field {
    let mut acc: Field = 0;
    let mut power: Field = 1;
    for i in 0..N {
        acc += tag[i] as Field * power;
        power *= 256;
    }
    acc
}

/// `payoutAttest::hash::payout_commitment`, over the intent as the terms carry it.
pub fn payout_commitment(intent_len: Field, intent: [Field; 3], iban_hash: Field) -> Field {
    Poseidon2::hash(
        [separator("eip/payout".as_bytes()), intent_len, intent[0], intent[1], intent[2], iban_hash],
        6,
    )
}

/// The address Bridge named, as `payoutAttest` packs it: `0x` and forty lowercase hex digits,
/// little-endian, 31 bytes a field.
pub fn deposit_address(len: Field, packed: [Field; 3]) -> EthAddress {
    assert(len == 42, "the deposit address is not an Ethereum address");
    assert(packed[2] == 0, "the deposit address is not an Ethereum address");
    let head: [u8; 31] = packed[0].to_le_bytes();
    let tail: [u8; 31] = packed[1].to_le_bytes();
    assert((head[0] == 0x30) & (head[1] == 0x78), "the deposit address is not 0x-prefixed");
    let mut value: Field = 0;
    for i in 2..31 {
        value = value * 16 + nibble(head[i]) as Field;
    }
    for i in 0..11 {
        value = value * 16 + nibble(tail[i]) as Field;
    }
    EthAddress::from_field(value)
}

fn nibble(byte: u8) -> u8 {
    let digit = (byte >= 0x30) & (byte <= 0x39);
    let lower = (byte >= 0x61) & (byte <= 0x66);
    assert(digit | lower, "the deposit address holds a byte that is not a hex digit");
    byte - (if digit { 0x30 } else if lower { 0x57 } else { 0 })
}

mod tests {
    use super::{deposit_address, payout_commitment};
    use aztec::protocol::{address::EthAddress, traits::FromField};

    /// `payoutAttest`'s own vectors: "intent-nordwind", and the IBAN hash it was minted over.
    global INTENT: [Field; 3] = [0x646e697764726f6e2d746e65746e69, 0, 0];
    global IBAN_HASH: Field = 0x25e702fbabdc50820331db210dec66c390a1cc68aef59ac9164517b053cb4945;
    global ADDRESS: [Field; 3] =
        [0x61646235323966323637316431666235666135643538613034383966317830, 0x3438396631303234636464, 0];

    #[test]
    fn the_commitment_is_the_one_the_payout_circuit_finds() {
        assert_eq(
            payout_commitment(15, INTENT, IBAN_HASH),
            0x1fc858095a00f0fab2f236bd99b654a498da19b4d783020a298bb291c03478b3,
        );
    }

    #[test]
    fn the_deposit_address_reads_back() {
        assert_eq(
            deposit_address(42, ADDRESS),
            EthAddress::from_field(0x1f9840a85d5af5bf1d1762f925bdaddc4201f984),
        );
    }

    #[test(should_fail_with = "the deposit address is not an Ethereum address")]
    fn a_short_address_is_refused() {
        let _ = deposit_address(41, ADDRESS);
    }

    #[test(should_fail_with = "the deposit address holds a byte that is not a hex digit")]
    fn an_address_that_is_not_hex_is_refused() {
        // "0xg…": the third byte is `g`.
        let _ = deposit_address(42, [ADDRESS[0] + 0x010000 * (0x67 - 0x31), ADDRESS[1], 0]);
    }
}
