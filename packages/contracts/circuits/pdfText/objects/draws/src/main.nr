//! Up to `DRAWS` objects a page draws through, read and refused if they paint what no lane reads.
//! The first slot may hold a form XObject, whose stream `form` inflates. The step is
//! `pdf_objects::steps::draws`.

use inflate::InflateWitness;
use pdf_objects::fold::{commit, State, Step};
use pdf_objects::steps::{draws, DrawAt, DrawRegions, DRAWS, STM_B, STM_C, STM_P, STM_T, stm_of};

fn main(
    state: State,
    stm: [u8; STM_P],
    prev: Field,
    at: [DrawAt; DRAWS],
    regions: [DrawRegions; DRAWS],
    form: InflateWitness<STM_C, STM_P, STM_T, STM_B>,
    keys_commit: Field,
) -> pub Step {
    let s = draws(state, stm_of(state, stm), prev, at, regions, form);
    Step { state_in: commit(state), state_out: commit(s), keys_commit }
}
