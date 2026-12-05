// @requirement SDKL-WAIT-001
use sdkruntime::runtime::wait::wait_until;
use sdkruntime::runtime::{Clock, Error, FakeClock};

#[test]
fn polls_on_the_clock_until_done_and_returns_a_done_result_without_polling() {
    let clock = FakeClock::new(0);
    let mut states = vec!["done", "running", "running"];
    let mut polled = Vec::new();
    let result = wait_until("pending".to_string(), |_| {
        let status = states.pop().unwrap().to_string();
        polled.push(status.clone());
        Ok(status)
    }, |current| current == "done", clock.as_ref(), 500, 10_000).unwrap();
    let immediate = wait_until("done".to_string(), |_| panic!("polled"), |current| current == "done", clock.as_ref(), 500, 10_000).unwrap();

    assert_eq!((result.as_str(), polled, clock.now()), ("done", vec!["running".to_string(), "running".to_string(), "done".to_string()], 1500));
    assert_eq!(immediate, "done");
}

#[test]
fn fails_with_wait_timeout_when_the_next_poll_would_pass_the_deadline() {
    let clock = FakeClock::new(0);
    let mut polls = 0;
    let error = wait_until("pending".to_string(), |_| {
        polls += 1;
        Ok(format!("running {}", polls))
    }, |_| false, clock.as_ref(), 400, 1000).unwrap_err();

    assert_eq!(error, Error::WaitTimeout("the work did not finish within 1000 ms".to_string()));
    assert_eq!((error.name(), polls, clock.now()), ("WaitTimeoutError", 2, 800));
}
