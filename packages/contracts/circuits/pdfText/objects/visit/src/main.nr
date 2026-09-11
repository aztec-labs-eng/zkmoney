//! Up to `VISITS` page-tree nodes, popped in order. The step is `pdf_objects::steps::visit`.

use pdf_objects::fold::{commit, State, Step};
use pdf_objects::steps::{STM_P, stm_of, visit, VISITS, VisitAt, VisitRegions};

fn main(
    state: State,
    stm: [u8; STM_P],
    at: [VisitAt; VISITS],
    regions: [VisitRegions; VISITS],
    keys_commit: Field,
) -> pub Step {
    let src = stm_of(state, stm);
    let mut s = state;
    for i in 0..VISITS {
        s = visit(s, src, at[i], regions[i]);
    }
    Step { state_in: commit(state), state_out: commit(s), keys_commit }
}
