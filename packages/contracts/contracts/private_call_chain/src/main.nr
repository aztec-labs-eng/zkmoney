use aztec::macros::aztec;

/// A guard on the one protocol behaviour `PaylinkEmail::fold_invoice_leaves` cannot work without: a
/// private function may enqueue a call to itself UNDER A CONDITION, to a depth its own witness
/// decides.
///
/// That is what lets one invoice of any length be folded a batch at a time inside a single
/// transaction. Nothing in the escrow's own tests reaches it, because a fold call needs real leaf
/// proofs before it does anything, and a compile does not settle it either — the question is whether
/// the kernel accepts a private call stack whose length is not fixed at compile time.
///
/// If a pin bump ever breaks this, the escrow's batching breaks with it, and this fails first and
/// says so.
#[aztec]
pub contract PrivateCallChain {
    use aztec::macros::functions::external;

    /// Sum `n` down to 1, one call per step.
    #[external("private")]
    fn chain(n: u32) -> Field {
        let mut acc = n as Field;
        if n > 1 {
            acc = acc + PrivateCallChain::at(self.address).chain(n - 1).call(self.context);
        }
        acc
    }

    /// The artifact loader requires a public dispatch, so the contract needs one public function.
    #[external("public")]
    fn ping() {}

    mod test;
}
