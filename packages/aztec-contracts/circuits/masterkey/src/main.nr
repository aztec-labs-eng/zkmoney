use std::hash::poseidon2;

//simple proof of master key

fn main(
  masterKey: Field,
  masterkeyHash: pub Field,
) -> pub bool {

  let circuitMasterKeyHash = poseidon2::Poseidon2::hash([masterKey], 1);

  assert(circuitMasterKeyHash == masterkeyHash, "master key hash mismatch");

  true

}

#[test]
fn test_masterkey() {
  let masterKey = 0x18482143cf6d148c9f16d4493a64b7e9260da2f1ac7ecdb34ba6fcd8553d5051;

  let masterkeyHash = poseidon2::Poseidon2::hash([masterKey], 1);

  assert(main(masterKey, masterkeyHash) == true);

}