use dep::aztec::macros::aztec;



#[aztec]
pub contract TwitterTLS {

  use dep::att_verifier_lib::{verify_attestation_hashing};
  use aztec::macros::{events::event, functions::{external, initializer}};
  use aztec::macros::storage::storage;

  global MAX_CONTENT_LEN: u32 = 1000;
  global MAX_URL_LEN: u32 = 1024;


// we will have to hardcode the twitter url


  #[external("private")]
  #[initializer]
  fn constructor(){}

  #[external("private")]
  fn verify_hash(
      public_key_x: [u8; 32],
      public_key_y: [u8; 32],
      hash: [u8; 32],
      signature: [u8; 64],
      request_url: BoundedVec<u8, MAX_URL_LEN>,
      allowed_url: BoundedVec<u8, MAX_URL_LEN>,
      data_hash: [u8; 32],
      plain_json_response_content: BoundedVec<u8, MAX_CONTENT_LEN>,
      id: Field,
  ) {
    let allowed_url_match_hash: Field = verify_attestation_hashing(
        public_key_x,
        public_key_y,
        hash,
        signature,
        request_url,
        allowed_url,
        data_hash,
        plain_json_response_content,
    );

    // arb logic kek
  }

}
