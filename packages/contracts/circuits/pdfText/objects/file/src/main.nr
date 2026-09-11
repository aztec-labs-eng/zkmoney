//! The file the walk reads: its block tree, and the sponge the body's decoded bytes are held to.
//! The step is `pdf_objects::steps::file`.

use pdf_objects::fold::{commit, STATE_START, Step};
use pdf_objects::steps::{file, FILE_MAX};

fn main(bytes: [u8; FILE_MAX], len: u32, keys_commit: Field) -> pub Step {
    Step { state_in: STATE_START, state_out: commit(file(bytes, len)), keys_commit }
}
