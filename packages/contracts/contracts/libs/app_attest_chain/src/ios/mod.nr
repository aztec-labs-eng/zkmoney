/// iOS-specific App Attest certificate verification functions.
/// Vendored from zkpassport/circuits facematch/ios.

pub mod constants;

use crate::constants::{APP_ATTEST_ENV_DEVELOPMENT, APP_ATTEST_ENV_PRODUCTION, CLIENT_DATA_HASH_LEN, OBSIDION_RP_ID_HASH};
use crate::utils::{find_subarray_index, get_array_slice, unsafe_get_asn1_element_length};
use constants::{AAGUID_DEVELOPMENT, AAGUID_PRODUCTION, OID_APPLE_NONCE_ID};
use crate::cert_chain::get_client_data_hash;

/// Extract the 32-byte nonce from Apple's App Attest certificate extension
/// OID: 1.2.840.113635.100.8.2
/// The nonce is stored in an ASN.1 OCTET STRING within the extension
pub fn get_nonce_from_credential_tbs<let TBS_MAX_LEN: u32>(tbs: [u8; TBS_MAX_LEN]) -> [u8; 32] {
    // Find Apple App Attest nonce extension OID in the TBS certificate
    let oid_offset = find_subarray_index(OID_APPLE_NONCE_ID, tbs);
    assert(oid_offset < TBS_MAX_LEN, "Nonce OID not found in credential certificate");
    // Look for OCTET STRING tag (04 20) within the next 10 bytes
    let NONCE_SEARCH_DISTANCE = 10;
    // We need to scan forward from the OID position to find the nonce
    let mut nonce_offset = TBS_MAX_LEN; // Default to not found
    let mut found = false;
    // Search for the OCTET STRING pattern (04 20) which indicates 32 bytes follow
    for i in 0..NONCE_SEARCH_DISTANCE {
        if (tbs[oid_offset + 11 + i] == 0x04) & (tbs[oid_offset + 11 + i + 1] == 0x20) & !found {
            nonce_offset = oid_offset + 11 + i + 2; // Skip the OCTET STRING tag and length
            found = true;
        }
    }
    // Ensure we found the nonce
    assert(nonce_offset < TBS_MAX_LEN, "Nonce not found in credential certificate");
    assert(found, "Nonce not found in credential certificate");
    // Extract the 32-byte nonce
    let mut nonce = [0u8; 32];
    for i in 0..32 {
        nonce[i] = tbs[nonce_offset + i];
    }
    nonce
}

/// Verify the rpIdHash in auth_data matches the Obsidion app identifier.
pub fn verify_rp_id_hash<let AUTH_DATA_MAX_LEN: u32>(
    auth_data: [u8; AUTH_DATA_MAX_LEN],
) -> bool {
    let rp_id_hash: [u8; 32] = get_array_slice(auth_data, 0);
    rp_id_hash == OBSIDION_RP_ID_HASH
}

/// Extract the AAGUID from authenticator data.
pub fn get_aaguid_from_auth_data<let AUTH_DATA_MAX_LEN: u32>(
    auth_data: [u8; AUTH_DATA_MAX_LEN],
) -> [u8; 16] {
    get_array_slice::<_, 16>(auth_data, 37)
}

/// Verify the environment (development or production) via AAGUID check.
pub fn verify_environment<let AUTH_DATA_MAX_LEN: u32>(
    environment: u8,
    auth_data: [u8; AUTH_DATA_MAX_LEN],
) -> bool {
    let mut verified = false;
    let aaguid = get_aaguid_from_auth_data(auth_data);
    if environment == APP_ATTEST_ENV_PRODUCTION {
        if aaguid == AAGUID_PRODUCTION {
            verified = true;
        }
    } else if environment == APP_ATTEST_ENV_DEVELOPMENT {
        if aaguid == AAGUID_DEVELOPMENT {
            verified = true;
        }
    }
    verified
}

/// Verify that auth_data and client_data are bound to the nonce in the credential certificate.
pub fn verify_auth_data_and_client_data<let CREDENTIAL_TBS_MAX_LEN: u32, let AUTH_DATA_MAX_LEN: u32, let CLIENT_DATA_LEN: u32>(
    credential_tbs: [u8; CREDENTIAL_TBS_MAX_LEN],
    auth_data: [u8; AUTH_DATA_MAX_LEN],
    client_data: [u8; CLIENT_DATA_LEN],
) -> bool {
    // Calculate the client data hash
    let client_data_len = unsafe { unsafe_get_asn1_element_length(client_data) };
    let client_data_hash: [u8; CLIENT_DATA_HASH_LEN] =
        get_client_data_hash(client_data, client_data_len);

    // Calculate auth data length
    let auth_data_len = unsafe { unsafe_calculate_auth_data_length(auth_data) };
    assert(auth_data_len > 0, "Invalid auth data length");
    assert(auth_data_len <= AUTH_DATA_MAX_LEN, "Invalid auth data length");

    // Concatenate auth_data || client_data_hash and SHA-256 to get nonce
    let mut concatenated = [0u8; AUTH_DATA_MAX_LEN + CLIENT_DATA_HASH_LEN];
    for i in 0..AUTH_DATA_MAX_LEN {
        if i < auth_data_len {
            concatenated[i] = auth_data[i];
        }
    }
    for i in 0..CLIENT_DATA_HASH_LEN {
        concatenated[auth_data_len + i] = client_data_hash[i];
    }
    let calculated_nonce = sha256::sha256_var(concatenated, auth_data_len + CLIENT_DATA_HASH_LEN);
    let nonce = get_nonce_from_credential_tbs(credential_tbs);
    calculated_nonce == nonce
}

/// Calculate the length of authenticator data by parsing its structure.
pub unconstrained fn unsafe_calculate_auth_data_length<let AUTH_DATA_MAX_LEN: u32>(
    auth_data: [u8; AUTH_DATA_MAX_LEN],
) -> u32 {
    let mut offset: u32 = 0;
    // Fixed prefix: rpIdHash (32) + flags (1) + signCount (4) = 37 bytes
    offset += 32;
    let flags = auth_data[offset];
    offset += 1;
    offset += 4;

    // Check Attested Credential Data flag (bit 6)
    let AT_FLAG: u8 = 0x40;
    let has_attested_credential_data = (flags & AT_FLAG) != 0;
    if has_attested_credential_data {
        offset += 16; // AAGUID
        let credential_id_length = unsafe_be16_at(auth_data, offset);
        offset += 2;
        offset += credential_id_length;
        let public_key_length = unsafe_parse_cbor_length_at(auth_data, offset);
        offset += public_key_length;
    }

    // Check Extensions flag (bit 7)
    let ED_FLAG: u8 = 0x80;
    let has_extensions = (flags & ED_FLAG) != 0;
    if has_extensions {
        let extension_length = unsafe_parse_cbor_length_at(auth_data, offset);
        offset += extension_length;
    }

    offset
}

unconstrained fn unsafe_be16_at<let N: u32>(data: [u8; N], offset: u32) -> u32 {
    ((data[offset] as u32) << 8) | (data[offset + 1] as u32)
}

unconstrained fn unsafe_parse_cbor_length_at<let N: u32>(data: [u8; N], offset: u32) -> u32 {
    unsafe_parse_cbor_length_slice(data, offset, N)
}

unconstrained fn unsafe_parse_cbor_length_slice<let N: u32>(
    cbor_bytes: [u8; N],
    start_offset: u32,
    _max_len: u32,
) -> u32 {
    let mut offset = start_offset;
    let first_byte = cbor_bytes[offset];
    let major_type = (first_byte >> 5) & 0x7;
    let additional_info = first_byte & 0x1f;

    offset += 1;

    let mut length: u32 = 0;
    if additional_info < 24 {
        length = additional_info as u32;
    } else if additional_info == 24 {
        length = cbor_bytes[offset] as u32;
        offset += 1;
    } else if additional_info == 25 {
        length = ((cbor_bytes[offset] as u32) << 8) | (cbor_bytes[offset + 1] as u32);
        offset += 2;
    } else if additional_info == 26 {
        length = ((cbor_bytes[offset] as u32) << 24)
            | ((cbor_bytes[offset + 1] as u32) << 16)
            | ((cbor_bytes[offset + 2] as u32) << 8)
            | (cbor_bytes[offset + 3] as u32);
        offset += 4;
    }

    if major_type == 2 {
        offset += length;
    } else if major_type == 3 {
        offset += length;
    } else if major_type == 4 {
        for _i in 0..length {
            let item_length = unsafe_parse_cbor_length_slice(cbor_bytes, offset, N);
            offset += item_length;
        }
    } else if major_type == 5 {
        for _i in 0..length {
            let key_length = unsafe_parse_cbor_length_slice(cbor_bytes, offset, N);
            offset += key_length;
            let value_length = unsafe_parse_cbor_length_slice(cbor_bytes, offset, N);
            offset += value_length;
        }
    } else if major_type == 6 {
        let tagged_length = unsafe_parse_cbor_length_slice(cbor_bytes, offset, N);
        offset += tagged_length;
    }

    offset - start_offset
}
