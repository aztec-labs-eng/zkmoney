use aztec::{
    macros::notes::note,
    protocol_types::{
        traits::{Deserialize, Packable, Serialize},
    },
};

/// Note for a Paylink
/// - The hash is the committed data, for paytoemail, this is the email hash
/// - For claim with zkpassport, this will be the committed data, ie the hash of the name, DOB, etc
/// - For Twitter, this will be the account handle etc.

/// The sender is needed so that initator of the paylink can claim back in
/// the appropriate time range.

/// The data field is the packed amount and claimable timestamps.
#[derive(Eq, Packable, Serialize, Deserialize)]
#[note]
pub struct PaylinkNote {
    pub hash: Field,
    pub sender_hash: Field,
    pub data: Field,
}
