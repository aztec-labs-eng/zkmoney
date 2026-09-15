//! The cross-reference the last `startxref` names, and the trailer's root, onto the state the `file`
//! leaf left. The step is `pdf_objects::steps::xref`.

use inflate::InflateWitness;
use pdf_objects::fold::{commit, State, Step};
use pdf_objects::steps::{xref, XrefAt, XrefRegions, XS_B, XS_C, XS_P, XS_T};

fn main(
    state: State,
    at: XrefAt,
    regions: XrefRegions,
    xs: InflateWitness<XS_C, XS_P, XS_T, XS_B>,
    keys_commit: Field,
) -> pub Step {
    let s = xref(state, at, regions, xs);
    Step { state_in: commit(state), state_out: commit(s), keys_commit }
}
