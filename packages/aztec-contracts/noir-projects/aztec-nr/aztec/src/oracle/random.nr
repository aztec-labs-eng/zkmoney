/// Returns an unconstrained random value. Note that it is not possible to constrain this value to prove that it is
/// truly random: we assume that the oracle is cooperating and returning random values.
/// In some applications this behavior might not be acceptable and other techniques might be more suitable, such as
/// producing pseudo-random values by hashing values outside of user control (like block hashes) or secrets.
pub unconstrained fn random() -> Field {
    rand_oracle()
}

#[oracle(getRandomField)]
unconstrained fn rand_oracle() -> Field {}


/*

- initialize
    - create_note

- get_note
    - get_notes
    - destroy_note
    - create_note

- get_note
    - get_notes (should return the second note)

----

- the first note isn't destroyed properly?
- the second create_note doesn't work properly?
- the second get_note doesn't work properly?
- is this lib-method specific?
- private mutable has to be replaced every time?

*/