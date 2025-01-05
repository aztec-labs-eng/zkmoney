use dep::aztec::macros::aztec;

#[aztec]
contract AuthenticatorInterface {
    use dep::aztec::{
        macros::{functions::{initializer, noinitcheck, private, view}, storage::storage},
    };
    use dep::authwit::entrypoint::app::{AppPayload, APP_PAYLOAD_SIZE};

    // #[private]
    // fn install(keys: [Field; MAX_WITNESS_LEN]) {
    //     debug_log("[EcdsaK256Module] install...");
    //     let sender = context.msg_sender();

    //     debug_log_format("keys {}", keys);
    // }

    #[private]
    fn validate(outer_hash: Field) -> bool {}

    #[private]
    fn validate_with_payload(outer_hash: Field, app_payload: AppPayload) -> bool {}

    #[private]
    fn install(keys: [Field; 500]) {}   
    
    #[private]
    fn uninstall() {}

    #[private]
    fn uninstall_with_inner_key(inner_key: Field) {}
}