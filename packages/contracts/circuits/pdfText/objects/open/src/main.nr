//! The catalog the trailer's root names, the object stream and the glyph table, onto the state the
//! `xref` leaf left. The step is `pdf_objects::steps::open`.

use inflate::InflateWitness;
use pdf_objects::fold::{commit, State, Step};
use pdf_objects::steps::{open, OpenAt, OpenRegions, STM_B, STM_C, STM_P, STM_T};
use pdf_text::font::FontTable;

fn main(
    state: State,
    at: OpenAt,
    regions: OpenRegions,
    stm: InflateWitness<STM_C, STM_P, STM_T, STM_B>,
    table: FontTable,
    keys_commit: Field,
) -> pub Step {
    let s = open(state, at, regions, stm, table);
    Step { state_in: commit(state), state_out: commit(s), keys_commit }
}
