// sdkloom Rust kit: waiting for a long-running operation.

use super::context::Clock;
use super::errors::Error;

// @block       lro.wait
// @summary     Waits for a long-running operation: polls until the result says the work is done, sleeping on the client's clock between polls, and fails with Error::WaitTimeout when the next poll would come after the deadline.
// @versions    >=1.70
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.3.3
// @quote       [1] "The 202 (Accepted) status code indicates that the request has been accepted for processing, but the processing has not been completed."
// @retrieved   2026-12-06
// @tests       tests/wait.rs
// @requirement SDKL-WAIT-001

/// Polls until done(result); the first result comes from starting the work.
pub fn wait_until<R>(first: R, mut poll: impl FnMut(&R) -> Result<R, Error>, done: impl Fn(&R) -> bool, clock: &dyn Clock, interval_ms: i64, timeout_ms: i64) -> Result<R, Error> {
    let deadline = clock.now() + timeout_ms;
    let mut current = first;
    while !done(&current) {
        if clock.now() + interval_ms > deadline {
            return Err(Error::WaitTimeout(format!("the work did not finish within {} ms", timeout_ms)));
        }
        clock.sleep(interval_ms);
        current = poll(&current)?;
    }
    Ok(current)
}

// @end
