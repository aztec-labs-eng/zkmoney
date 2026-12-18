//! The one tokio runtime every call runs on. Swift and Kotlin await the exported futures on their
//! own executors; the work runs here, so the PXE's queues and timers always have a runtime.

use std::future::Future;
use std::pin::Pin;
use std::sync::OnceLock;
use std::task::{Context, Poll};

use tokio::runtime::{Builder, Runtime};
use tokio::task::{JoinError, JoinHandle};

use crate::NativePxeError;

pub(crate) fn runtime() -> Result<&'static Runtime, NativePxeError> {
    static RUNTIME: OnceLock<Result<Runtime, String>> = OnceLock::new();
    RUNTIME
        .get_or_init(|| {
            Builder::new_multi_thread()
                .enable_all()
                .thread_name("native-pxe")
                // The simulator's ACVM recurses through nested calls.
                .thread_stack_size(8 << 20)
                .build()
                .map_err(|e| e.to_string())
        })
        .as_ref()
        .map_err(|message| NativePxeError::failed(format!("the runtime did not start: {message}")))
}

/// Runs `task` on the runtime. Dropping the returned future, as a cancelled task does, aborts it.
pub(crate) async fn run<T, F>(task: F) -> Result<T, NativePxeError>
where
    F: Future<Output = Result<T, NativePxeError>> + Send + 'static,
    T: Send + 'static,
{
    AbortOnDrop(runtime()?.spawn(task))
        .await
        .unwrap_or_else(|e| Err(NativePxeError::failed(e)))
}

struct AbortOnDrop<T>(JoinHandle<T>);

impl<T> Future for AbortOnDrop<T> {
    type Output = Result<T, JoinError>;

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        Pin::new(&mut self.0).poll(cx)
    }
}

impl<T> Drop for AbortOnDrop<T> {
    fn drop(&mut self) {
        self.0.abort();
    }
}
