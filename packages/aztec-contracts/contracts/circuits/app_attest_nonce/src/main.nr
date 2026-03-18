/// Sub-circuit 1: Nonce binding + environment check (Steps 3-4).
///
/// Tests that auth_data and client_data are correctly bound to the nonce
/// in the credential certificate, and that the environment AAGUID matches.
///
/// ~10k constraints (no non-native field arithmetic).

use app_attest_chain_lib::{
    constants::{
        AUTH_DATA_MAX_LEN,
        CREDENTIAL_TBS_MAX_LEN,
        CLIENT_DATA_MAX_LEN,
    },
    ios::{
        verify_auth_data_and_client_data,
        verify_environment,
    },
};

fn main(
    credential_tbs: [u8; CREDENTIAL_TBS_MAX_LEN],
    auth_data: [u8; AUTH_DATA_MAX_LEN],
    client_data: [u8; CLIENT_DATA_MAX_LEN],
    environment: u8,
) -> pub bool {
    // Step 3: Verify auth_data and client_data are bound to nonce in cert
    let auth_data_valid = verify_auth_data_and_client_data(
        credential_tbs,
        auth_data,
        client_data,
    );
    assert(auth_data_valid, "Auth data and client data verification failed");

    // Step 4: Verify environment (AAGUID check)
    let env_valid = verify_environment(environment, auth_data);
    assert(env_valid, "Environment verification failed");

    true
}
