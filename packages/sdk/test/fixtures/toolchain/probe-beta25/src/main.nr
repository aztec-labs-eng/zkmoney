use aztec::macros::aztec;

/// Smallest contract that still carries a private function, and therefore a private-function
/// verification key — which is what a contract class id commits to. Deliberately has no
/// storage, notes, or cross-contract calls: this probe answers "can the current stack load,
/// publish, prove and land bytecode compiled at an older pin", nothing broader.
#[aztec]
pub contract ToolchainProbe {
    use aztec::macros::functions::external;

    #[external("private")]
    fn ping() {}
}
