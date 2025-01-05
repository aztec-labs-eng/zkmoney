use dep::aztec::{
    keys::getters::{get_nsk_app, get_public_keys},
    macros::notes::note,
    note::utils::compute_note_hash_for_nullify,
    oracle::debug_log::{debug_log, debug_log_format},
    protocol_types::{
        constants::GENERATOR_INDEX__NOTE_NULLIFIER,
        hash::poseidon2_hash_with_separator,
        traits::{Deserialize, Serialize},
    },
};
use dep::aztec::prelude::{AztecAddress, NoteHeader, NullifiableNote, PrivateContext};
use dep::aztec::protocol_types::abis::function_selector::FunctionSelector;
use dep::authwit::auth_witness::get_auth_witness;


global INSTALL_KEYS_LEN: u32 = 500;

struct PublicKey {
    x: Field,
    y: Field
}

impl PublicKey {
    #[contract_library_method]
    pub fn verify(self: Self, outer_hash: Field) -> bool {
       // Load auth witness
        let witness: [Field; 500] = get_auth_witness(outer_hash);

        // extract signature from witness
        let base_index = 2;
        let mut signature: [u8; 64] = [0; 64];
        for i in 0..64 {
            signature[i] = witness[base_index + i] as u8;
        }

        let pub_key = std::embedded_curve_ops::EmbeddedCurvePoint {
            x: self.x,
            y: self.y,
            is_infinite: false,
        };

        schnorr::verify_signature(pub_key, signature, outer_hash.to_be_bytes::<32>())
    }

    pub fn is_valid(self: Self) -> bool {
        (self.x != 0) & (self.y != 0)
    }
}

#[note]
#[derive(Serialize, Deserialize)]
struct SessionKeyNote {
    target: AztecAddress,
    key: PublicKey,
    selector: u32,
    enabled: bool,
    owner: AztecAddress,
}

impl SessionKeyNote {
    pub fn new(target: AztecAddress, key: PublicKey, selector: u32, enabled: bool, owner: AztecAddress) -> Self {  
        SessionKeyNote { target, key, selector, enabled, owner, header: NoteHeader::empty() }
    }

    pub fn empty() -> Self {    
        SessionKeyNote {
            target: AztecAddress::zero(),
            key: PublicKey { x: 0, y: 0 },
            selector: 0,
            enabled: false,
            owner: AztecAddress::zero(),
            header: NoteHeader::empty(),
        }
    }

    pub fn get_id(self: Self) -> Field {  
        dep::std::hash::poseidon2::Poseidon2::hash(
            [
                self.target.to_field(), 
                self.selector as Field,
                self.owner.to_field()
            ],
            3
        )
    }

    pub fn get_id_from_args(target: AztecAddress, selector: Field, owner: AztecAddress) -> Field {  
        dep::std::hash::poseidon2::Poseidon2::hash(
            [
                target.to_field(), 
                selector,
                owner.to_field()
            ],
            3
        )
    }

    pub fn from_bytes(data: [Field; 500]) -> Self {
        SessionKeyNote {
            target: AztecAddress::from_field(data[0]),
            key: PublicKey { x: data[1], y: data[2] },
            selector: data[3] as u32,
            enabled: false,
            owner: AztecAddress::zero(),
            header: NoteHeader::empty(),
        }
    }

    pub fn is_valid(self: Self) -> bool {
        (self.target != AztecAddress::zero()) & 
        (self.selector != 0) & 
        (self.key.is_valid())
    }
}

impl NullifiableNote for SessionKeyNote {

    fn compute_nullifier(
        self,
        context: &mut PrivateContext,
        note_hash_for_nullify: Field,
    ) -> Field {
        let owner_npk_m_hash: Field = get_public_keys(self.owner).npk_m.hash();
        let secret = context.request_nsk_app(owner_npk_m_hash);
        poseidon2_hash_with_separator(
            [note_hash_for_nullify, secret],
            GENERATOR_INDEX__NOTE_NULLIFIER as Field,
        )
    }

    unconstrained fn compute_nullifier_without_context(self) -> Field {
        let note_hash_for_nullify = compute_note_hash_for_nullify(self);
        let owner_npk_m_hash: Field = get_public_keys(self.owner).npk_m.hash();
        let secret = get_nsk_app(owner_npk_m_hash);
        poseidon2_hash_with_separator(
            [note_hash_for_nullify, secret],
            GENERATOR_INDEX__NOTE_NULLIFIER as Field,
        )
    }
}
