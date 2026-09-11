//! Up to `DRAWS` objects a page draws through, read and refused if they paint. The step is
//! `pdf_objects::steps::draws`.

use pdf_objects::fold::{commit, State, Step};
use pdf_objects::steps::{draws, DrawAt, DrawRegions, DRAWS, STM_P, stm_of};

fn main(
    state: State,
    stm: [u8; STM_P],
    prev: Field,
    at: [DrawAt; DRAWS],
    regions: [DrawRegions; DRAWS],
    keys_commit: Field,
) -> pub Step {
    let s = draws(state, stm_of(state, stm), prev, at, regions);
    Step { state_in: commit(state), state_out: commit(s), keys_commit }
}
