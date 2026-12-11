// sdkloom Rust kit: retries with backoff, Retry-After and idempotency keys.

use super::context::Clock;
use super::errors::{retryable_status, Error};
use super::http::{Request, Response};
use std::cell::RefCell;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

// @block       client.retry
// @summary     Built-in retries (off by default): a retryable outcome (a 408, 429 or 5xx response, or a transport error of reason network or timeout, never a cancellation) is sent again up to RetryPolicy::max_retries times, after min(max_delay_ms, initial_delay_ms * 2^(n-1)) milliseconds times a jitter factor in [0.5, 1.0), or after the Retry-After the response sent (delta-seconds or an IMF-fixdate HTTP-date read by hand and compared with the client's Clock, capped at max_delay_ms, without jitter); the wait is Clock::sleep. A POST or PATCH is repeated only with an idempotency header (the call's key, or a random UUID v4 made once when auto_idempotency_key is set) or when retry_non_idempotent is set. A call whose async future was dropped stops waiting and fails as cancelled.
// @versions    >=1.70
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.6.4
// @quote       [1] "The server MAY send a Retry-After header field (Section 10.2.3) to suggest an appropriate amount of time for the client to wait before retrying the request."
// @source      [2] https://www.rfc-editor.org/rfc/rfc9110#section-9.2.2
// @quote       [2] "A request method is considered "idempotent" if the intended effect on the server of multiple identical requests with that method is the same as the effect for a single such request."
// @source      [3] https://www.rfc-editor.org/rfc/rfc9110#section-5.6.7
// @quote       [3] "IMF-fixdate = day-name "," SP date1 SP time-of-day SP GMT"
// @retrieved   2026-12-11
// @tests       tests/retry.rs
// @requirement SDKL-RETRY-001
// @requirement SDKL-RETRY-002
// @requirement SDKL-RETRY-003
// @requirement SDKL-ERR-004
// @requirement SDKL-LIFE-002

const MILLIS_PER_SECOND: i64 = 1000;
const SECONDS_PER_DAY: i64 = 86_400;
/// The longest a cancellable wait sleeps in one piece, so that a cancellation is noticed.
const CANCEL_SLICE_MS: i64 = 25;
/// Backoff doubles at most this many times; 2^32 times any delay is far past every cap.
const MAX_DOUBLINGS: u32 = 32;
const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/// How a client repeats requests that failed in a way that may pass. The default does not retry.
#[derive(Clone, Debug, PartialEq)]
pub struct RetryPolicy {
    /// Retries after the first attempt; 0 turns retries off.
    pub max_retries: u32,
    /// The delay before the first retry; it doubles for each one after it.
    pub initial_delay_ms: u64,
    /// The longest delay, also the cap for a Retry-After.
    pub max_delay_ms: u64,
    /// Multiplies each backoff delay by a random factor in [0.5, 1.0).
    pub jitter: bool,
    /// Retry POST and PATCH even without an idempotency key.
    pub retry_non_idempotent: bool,
    /// The header an idempotency key is sent in.
    pub idempotency_header: String,
    /// Give a POST or PATCH that has no key a random UUID v4 key, the same for every attempt.
    pub auto_idempotency_key: bool,
}

impl Default for RetryPolicy {
    fn default() -> RetryPolicy {
        RetryPolicy {
            max_retries: 0,
            initial_delay_ms: 500,
            max_delay_ms: 30_000,
            jitter: true,
            retry_non_idempotent: false,
            idempotency_header: "Idempotency-Key".to_string(),
            auto_idempotency_key: false,
        }
    }
}

thread_local! {
    static CANCEL: RefCell<Option<Arc<AtomicBool>>> = RefCell::new(None);
}

/// Runs work with a cancellation flag the calls on this thread watch: when it is set, a retry's wait ends and the call
/// fails as cancelled. Used by the async client, which sets it when a future is dropped.
pub fn with_cancellation<T>(flag: Arc<AtomicBool>, work: impl FnOnce() -> T) -> T {
    let previous = CANCEL.with(|cell| cell.replace(Some(flag)));
    let result = work();
    CANCEL.with(|cell| cell.replace(previous));
    result
}

fn cancelled() -> bool {
    CANCEL.with(|cell| cell.borrow().as_ref().map(|flag| flag.load(Ordering::SeqCst)).unwrap_or(false))
}

fn watching() -> bool {
    CANCEL.with(|cell| cell.borrow().is_some())
}

/// Days from 1970-01-01 to a civil date (proleptic Gregorian calendar).
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let year_of_era = year.rem_euclid(400);
    let shifted_month = (month + 9) % 12;
    let day_of_year = (153 * shifted_month + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

/// An IMF-fixdate ("Wed, 21 Oct 2015 07:28:00 GMT") as milliseconds since the Unix epoch; None for any other text.
pub fn parse_http_date(text: &str) -> Option<i64> {
    let parts: Vec<&str> = text.split_whitespace().collect();
    if parts.len() != 6 || !parts[0].ends_with(',') || parts[5] != "GMT" {
        return None;
    }
    let day: i64 = parts[1].parse().ok()?;
    let month = MONTHS.iter().position(|name| name.eq_ignore_ascii_case(parts[2]))? as i64 + 1;
    let year: i64 = parts[3].parse().ok()?;
    let clock: Vec<i64> = parts[4].split(':').map(|piece| piece.parse::<i64>().ok()).collect::<Option<Vec<i64>>>()?;
    if clock.len() != 3 || parts[3].len() != 4 || !(1..=31).contains(&day) || clock[0] > 23 || clock[1] > 59 || clock[2] > 60 {
        return None;
    }
    let seconds = days_from_civil(year, month, day) * SECONDS_PER_DAY + clock[0] * 3600 + clock[1] * 60 + clock[2];
    Some(seconds.saturating_mul(MILLIS_PER_SECOND))
}

/// The wait a Retry-After value asks for in milliseconds (delta-seconds, or an HTTP-date compared with `now_ms`); at
/// least 0. None when it cannot be read.
pub fn retry_after_ms(value: &str, now_ms: i64) -> Option<i64> {
    let text = value.trim();
    if !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit()) {
        return Some(text.parse::<i64>().unwrap_or(i64::MAX).saturating_mul(MILLIS_PER_SECOND));
    }
    parse_http_date(text).map(|at| (at - now_ms).max(0))
}

/// The wait before retry number `n` (from 1): the Retry-After the response sent, else exponential backoff.
pub fn delay_ms(policy: &RetryPolicy, n: u32, retry_after: Option<&str>, now_ms: i64) -> i64 {
    let cap = i64::try_from(policy.max_delay_ms).unwrap_or(i64::MAX);
    if let Some(asked) = retry_after.and_then(|value| retry_after_ms(value, now_ms)) {
        return asked.min(cap);
    }
    let doublings = n.saturating_sub(1).min(MAX_DOUBLINGS);
    let backoff = policy.initial_delay_ms.saturating_mul(1u64 << doublings).min(policy.max_delay_ms);
    let backoff = i64::try_from(backoff).unwrap_or(i64::MAX);
    if policy.jitter {
        (backoff as f64 * (0.5 + 0.5 * super::lang::js_random())) as i64
    } else {
        backoff
    }
}

fn idempotent_method(method: &str) -> bool {
    ["GET", "HEAD", "OPTIONS", "PUT", "DELETE", "TRACE"].contains(&method.to_ascii_uppercase().as_str())
}

/// Whether a request may be sent again: an idempotent method, an idempotency header, or retry_non_idempotent.
pub fn repeatable(policy: &RetryPolicy, request: &Request) -> bool {
    idempotent_method(&request.method) || request.header(&policy.idempotency_header).is_some() || policy.retry_non_idempotent
}

/// Sleeps on the client's clock; a cancellation ends the wait early and fails the call.
fn wait(clock: &dyn Clock, ms: i64) -> Result<(), Error> {
    if !watching() || ms <= CANCEL_SLICE_MS {
        if cancelled() {
            return Err(Error::cancelled());
        }
        clock.sleep(ms);
        return if cancelled() { Err(Error::cancelled()) } else { Ok(()) };
    }
    let mut left = ms;
    while left > 0 {
        if cancelled() {
            return Err(Error::cancelled());
        }
        let step = left.min(CANCEL_SLICE_MS);
        clock.sleep(step);
        left -= step;
    }
    if cancelled() {
        Err(Error::cancelled())
    } else {
        Ok(())
    }
}

/// Sends the request with `attempt` and again for each retryable outcome the policy allows. The idempotency key (the
/// call's, or one made here) is the same on every attempt.
pub fn send_with_retry(policy: &RetryPolicy, clock: &dyn Clock, request: Request, attempt: &dyn Fn(Request) -> Result<Response, Error>) -> Result<Response, Error> {
    let keyed = ["POST", "PATCH"].contains(&request.method.to_ascii_uppercase().as_str()) && policy.auto_idempotency_key && request.header(&policy.idempotency_header).is_none();
    let request = if keyed { request.with_header(&policy.idempotency_header, &super::lang::js_random_uuid()) } else { request };
    let allowed = repeatable(policy, &request);
    let mut n = 1u32;
    loop {
        if cancelled() {
            return Err(Error::cancelled());
        }
        let outcome = attempt(request.clone());
        if !allowed || n > policy.max_retries {
            return outcome;
        }
        let (retryable, retry_after) = match &outcome {
            Ok(response) => (retryable_status(response.status), response.header("retry-after")),
            Err(Error::Transport(failure)) => (failure.retryable(), None),
            Err(_) => (false, None),
        };
        if !retryable {
            return outcome;
        }
        wait(clock, delay_ms(policy, n, retry_after.as_deref(), clock.now()))?;
        n += 1;
    }
}

// @end
