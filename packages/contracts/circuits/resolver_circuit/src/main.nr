use aztec::protocol::{
    address::{AztecAddress, EthAddress},
    hash::poseidon2_hash_with_separator,
    traits::ToField,
};
use oxide_lib::recipient_commitment::compute_recipient_commitment;
use zk_money_constants::MAX_NONCE;

/// Poseidon2 separator of the shared secret commitment an account's record holds: the first four bytes of
/// `sha256("ZKMONEY_RESOLVER_SHARED_SECRET_COMMITMENT")`. `@obsidion/core/constants` holds a copy.
global DOM_SEP__RESOLVER_SHARED_SECRET_COMMITMENT: u32 = 3774772144;

/// Poseidon2 separator of a salt: the first four bytes of `sha256("ZKMONEY_RESOLVER_SHARED_SECRET_SALT")`.
/// `@obsidion/core/constants` holds a copy.
global DOM_SEP__RESOLVER_SHARED_SECRET_SALT: u32 = 3857453136;

struct ResolutionPublicInputs {
    recipient_commitment: Field,
    shared_secret_salt: Field,
    shared_secret_commitment: Field,
    account: EthAddress,
    user_l2_address: AztecAddress,
    day: u32,
}

/// Proves that a SIPA's salt is the hash of the account's resolver shared secret at the day and nonce, and that the shared secret is the
/// one the account's record commits to. internal-docs/oxide-periphery/resolver-shared-secret.md defines each value.
fn main(
    shared_secret: Field,
    nonce: u32,
    account: EthAddress,
    user_l2_address: AztecAddress,
    day: u32,
) -> pub ResolutionPublicInputs {
    assert(nonce < MAX_NONCE, "nonce out of range");

    let shared_secret_commitment = poseidon2_hash_with_separator(
        [shared_secret, account.to_field()],
        DOM_SEP__RESOLVER_SHARED_SECRET_COMMITMENT,
    );
    let shared_secret_salt = poseidon2_hash_with_separator(
        [shared_secret, account.to_field(), day as Field, nonce as Field],
        DOM_SEP__RESOLVER_SHARED_SECRET_SALT,
    );
    let recipient_commitment = compute_recipient_commitment(shared_secret_salt, user_l2_address);

    ResolutionPublicInputs {
        recipient_commitment,
        shared_secret_salt,
        shared_secret_commitment,
        account,
        user_l2_address,
        day,
    }
}

mod test {
    use crate::{main, MAX_NONCE};
    use aztec::protocol::{address::{AztecAddress, EthAddress}, traits::FromField};

    // packages/l1-contracts/test/fixtures/resolver_shared_secret.json holds the same shared secret, account and outputs.
    global SHARED_SECRET: Field =
        0x2f0c6fbf3c5e7d8a91b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718;
    global ACCOUNT: Field = 0x1111111111111111111111111111111111111111;
    global SHARED_SECRET_COMMITMENT: Field =
        0x2c4820fb988a119222c154bd3920ff58e51476ce33282a3c7bc72c443d6514e8;

    fn resolve(day: u32, nonce: u32) -> crate::ResolutionPublicInputs {
        main(
            SHARED_SECRET,
            nonce,
            EthAddress::from_field(ACCOUNT),
            AztecAddress::from_field(
                0x0ead00000000000000000000000000000000000000000000000000000000bee0,
            ),
            day,
        )
    }

    #[test]
    fn matches_the_typescript_derivations() {
        let first = resolve(20443, 0);
        assert_eq(first.shared_secret_commitment, SHARED_SECRET_COMMITMENT);
        assert_eq(
            first.shared_secret_salt,
            0x16ab2b92ac0e649c3b40bc20ddcb1be8666451fed54294fa8df1488b870cc438,
        );
        assert_eq(
            resolve(20444, 999999).shared_secret_salt,
            0x07054920f8aff1b9913c72db8f1860b80bf3f97e97f791e554963362a957b4b9,
        );
    }

    #[test(should_fail_with = "nonce out of range")]
    fn nonce_at_max_is_rejected() {
        let _ = resolve(20443, MAX_NONCE);
    }
}
