// @requirement SDKL-ASYNC-001
// @requirement SDKL-LIFE-002
use sdkruntime::runtime::aio::{AsyncStream, Blocking, Pool};
use sdkruntime::runtime::retry::{send_with_retry, RetryPolicy};
use sdkruntime::runtime::{Clock, Error, Request, Response};
use std::future::Future;
use std::pin::{pin, Pin};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::task::{Context, Poll, Wake, Waker};
use std::thread::{self, ThreadId};
use std::time::Duration;

/// An executor in a dozen lines: parks the thread until the waker says the future can make progress.
struct Parker {
    woken: Mutex<bool>,
    signal: Condvar,
    wakes: AtomicUsize,
}

impl Wake for Parker {
    fn wake(self: Arc<Self>) {
        self.wakes.fetch_add(1, Ordering::SeqCst);
        *self.woken.lock().unwrap() = true;
        self.signal.notify_all();
    }
}

fn parker() -> Arc<Parker> {
    Arc::new(Parker { woken: Mutex::new(false), signal: Condvar::new(), wakes: AtomicUsize::new(0) })
}

fn block_on<F: Future>(future: F) -> F::Output {
    let parker = parker();
    let waker = Waker::from(parker.clone());
    let mut context = Context::from_waker(&waker);
    let mut future = pin!(future);
    loop {
        if let Poll::Ready(value) = future.as_mut().poll(&mut context) {
            return value;
        }
        let mut woken = parker.woken.lock().unwrap();
        while !*woken {
            woken = parker.signal.wait(woken).unwrap();
        }
        *woken = false;
    }
}

fn next<T: Send + 'static>(stream: &mut AsyncStream<T>) -> Option<T> {
    block_on(stream.next())
}

#[test]
fn runs_the_blocking_work_on_another_thread_and_returns_its_value() {
    let caller: ThreadId = thread::current().id();

    let (value, worker) = block_on(Blocking::new(move || (21 * 2, thread::current().id())));

    assert_eq!(value, 42);
    assert_ne!(worker, caller);
}

#[test]
fn does_nothing_until_polled_and_wakes_the_task_when_the_work_is_done() {
    let started = Arc::new(AtomicBool::new(false));
    let flag = started.clone();
    let mut future = Blocking::new(move || {
        flag.store(true, Ordering::SeqCst);
        "done"
    });
    thread::sleep(Duration::from_millis(20));
    assert!(!started.load(Ordering::SeqCst));

    let parker = parker();
    let waker = Waker::from(parker.clone());
    let mut context = Context::from_waker(&waker);
    let first = Pin::new(&mut future).poll(&mut context);
    let mut woken = parker.woken.lock().unwrap();
    while !*woken {
        woken = parker.signal.wait(woken).unwrap();
    }
    drop(woken);
    let second = Pin::new(&mut future).poll(&mut context);

    assert_eq!(first, Poll::Pending);
    assert_eq!(second, Poll::Ready("done"));
    assert_eq!(parker.wakes.load(Ordering::SeqCst), 1);
}

#[test]
fn a_panic_in_the_work_is_raised_where_the_future_is_awaited() {
    let result = std::panic::catch_unwind(|| block_on(Blocking::new(|| -> i32 { panic!("the call exploded") })));

    let cause = result.unwrap_err();
    assert_eq!(cause.downcast_ref::<&str>(), Some(&"the call exploded"));
}

#[test]
fn a_stream_produces_an_item_only_when_the_consumer_asks_for_it() {
    let produced = Arc::new(AtomicUsize::new(0));
    let count = produced.clone();
    let mut stream = AsyncStream::new(move |sink| {
        for item in 1..=3 {
            count.fetch_add(1, Ordering::SeqCst);
            if !sink.send(item) {
                return;
            }
        }
    });
    thread::sleep(Duration::from_millis(20));
    assert_eq!(produced.load(Ordering::SeqCst), 0);

    assert_eq!(next(&mut stream), Some(1));
    thread::sleep(Duration::from_millis(20));
    assert_eq!(produced.load(Ordering::SeqCst), 1);
    assert_eq!(next(&mut stream), Some(2));
    assert_eq!(next(&mut stream), Some(3));
    assert_eq!(next(&mut stream), None);
    assert_eq!(next(&mut stream), None);
    assert_eq!(produced.load(Ordering::SeqCst), 3);
}

#[test]
fn dropping_a_stream_tells_the_producer_to_stop() {
    let stopped = Arc::new((Mutex::new(false), Condvar::new()));
    let signal = stopped.clone();
    let mut stream = AsyncStream::new(move |sink| {
        let mut item = 0;
        while sink.send(item) {
            item += 1;
        }
        *signal.0.lock().unwrap() = true;
        signal.1.notify_all();
    });
    assert_eq!(next(&mut stream), Some(0));

    drop(stream);

    let (flag, condvar) = &*stopped;
    let mut done = flag.lock().unwrap();
    while !*done {
        done = condvar.wait_timeout(done, Duration::from_secs(5)).unwrap().0;
    }
    assert!(*done);
}

#[test]
fn a_panic_in_the_producer_is_raised_when_the_next_item_is_awaited() {
    let mut stream = AsyncStream::new(|sink| {
        sink.send(1);
        panic!("the stream exploded");
    });
    assert_eq!(next(&mut stream), Some(1));

    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| next(&mut stream)));

    assert_eq!(result.unwrap_err().downcast_ref::<&str>(), Some(&"the stream exploded"));
}


fn poll_once<F: Future + Unpin>(future: &mut F) -> Poll<F::Output> {
    let waker = Waker::from(parker());
    Pin::new(future).poll(&mut Context::from_waker(&waker))
}

fn wait_until(what: &str, condition: impl Fn() -> bool) {
    for _ in 0..500 {
        if condition() {
            return;
        }
        thread::sleep(Duration::from_millis(10));
    }
    panic!("timed out waiting for {}", what);
}

#[test]
fn many_calls_share_a_bounded_pool_instead_of_one_thread_each() {
    let pool = Pool::new(2);
    let running = Arc::new(AtomicUsize::new(0));
    let most = Arc::new(AtomicUsize::new(0));
    let threads = Arc::new(Mutex::new(std::collections::HashSet::new()));
    let mut calls: Vec<Blocking<usize>> = (0..8)
        .map(|index| {
            let (running, most, threads) = (running.clone(), most.clone(), threads.clone());
            Blocking::on(&pool, move || {
                let now = running.fetch_add(1, Ordering::SeqCst) + 1;
                most.fetch_max(now, Ordering::SeqCst);
                threads.lock().unwrap().insert(thread::current().id());
                thread::sleep(Duration::from_millis(30));
                running.fetch_sub(1, Ordering::SeqCst);
                index
            })
        })
        .collect();
    // Start every call before awaiting any.
    calls.iter_mut().for_each(|call| assert_eq!(poll_once(call), Poll::Pending));

    let results: Vec<usize> = calls.into_iter().map(block_on).collect();

    assert_eq!(results, (0..8).collect::<Vec<_>>());
    assert!(most.load(Ordering::SeqCst) <= 2, "{} at once", most.load(Ordering::SeqCst));
    assert!(threads.lock().unwrap().len() <= 2);
    assert!(pool.workers() <= 2);
    assert_eq!(pool.max_workers(), 2);
}

#[test]
fn the_shared_pool_has_eight_workers() {
    assert_eq!(Pool::global().max_workers(), 8);
}

#[test]
fn threads_start_lazily_and_only_as_needed() {
    let pool = Pool::new(8);
    assert_eq!(pool.workers(), 0);

    block_on(Blocking::on(&pool, || ()));
    block_on(Blocking::on(&pool, || ()));

    assert!(pool.workers() <= 2);
    assert!(pool.workers() >= 1);
}

#[test]
fn dropping_a_future_before_its_work_started_cancels_the_work() {
    let pool = Pool::new(1);
    let gate = Arc::new(AtomicBool::new(false));
    let release = gate.clone();
    let mut blocker = Blocking::on(&pool, move || {
        while !release.load(Ordering::SeqCst) {
            thread::sleep(Duration::from_millis(5));
        }
    });
    assert_eq!(poll_once(&mut blocker), Poll::Pending);
    let ran = Arc::new(AtomicBool::new(false));
    let flag = ran.clone();
    let mut queued = Blocking::on(&pool, move || flag.store(true, Ordering::SeqCst));
    assert_eq!(poll_once(&mut queued), Poll::Pending);

    drop(queued);
    gate.store(true, Ordering::SeqCst);
    block_on(blocker);
    // A job that does run, queued after the cancelled one, proves the worker went past it.
    block_on(Blocking::on(&pool, || ()));

    assert!(!ran.load(Ordering::SeqCst));
}

#[test]
fn dropping_a_future_whose_work_is_running_discards_the_result_without_interrupting_it() {
    let pool = Pool::new(1);
    let started = Arc::new(AtomicBool::new(false));
    let finished = Arc::new(AtomicBool::new(false));
    let (begin, end) = (started.clone(), finished.clone());
    let mut running = Blocking::on(&pool, move || {
        begin.store(true, Ordering::SeqCst);
        thread::sleep(Duration::from_millis(80));
        end.store(true, Ordering::SeqCst);
        42
    });
    assert_eq!(poll_once(&mut running), Poll::Pending);
    wait_until("the work to start", || started.load(Ordering::SeqCst));

    drop(running);

    wait_until("the work to finish", || finished.load(Ordering::SeqCst));
    assert_eq!(block_on(Blocking::on(&pool, || "still serving")), "still serving");
}

#[test]
fn dropping_a_future_ends_a_retry_wait_in_its_work_as_a_cancellation() {
    struct RealClock;
    impl Clock for RealClock {
        fn now(&self) -> i64 {
            0
        }
        fn sleep(&self, ms: i64) {
            thread::sleep(Duration::from_millis(ms as u64));
        }
    }
    let pool = Pool::new(1);
    let attempts = Arc::new(AtomicUsize::new(0));
    let outcome: Arc<Mutex<Option<Result<Response, Error>>>> = Arc::new(Mutex::new(None));
    let (count, result) = (attempts.clone(), outcome.clone());
    let mut call = Blocking::on(&pool, move || {
        let attempt = |_request: Request| -> Result<Response, Error> {
            count.fetch_add(1, Ordering::SeqCst);
            Ok(Response::new(503, vec![], vec![]))
        };
        // Without cancellation this would wait 20 s before its second attempt.
        let policy = RetryPolicy { max_retries: 3, initial_delay_ms: 20_000, jitter: false, ..RetryPolicy::default() };
        *result.lock().unwrap() = Some(send_with_retry(&policy, &RealClock, Request::new("GET", "https://api.test/x"), &attempt));
    });
    assert_eq!(poll_once(&mut call), Poll::Pending);
    wait_until("the first attempt", || attempts.load(Ordering::SeqCst) == 1);

    drop(call);

    wait_until("the wait to end", || outcome.lock().unwrap().is_some());
    match outcome.lock().unwrap().take() {
        Some(Err(Error::Transport(failure))) => assert_eq!(failure.reason, "cancelled"),
        other => panic!("expected a cancellation, got {:?}", other),
    }
    assert_eq!(attempts.load(Ordering::SeqCst), 1);
}

#[test]
fn streams_use_the_pool_and_free_their_worker_when_they_end_or_are_dropped() {
    let pool = Pool::new(1);
    let mut first = AsyncStream::on(&pool, |sink| {
        for item in 1..=2 {
            if !sink.send(item) {
                return;
            }
        }
    });
    assert_eq!((next(&mut first), next(&mut first), next(&mut first)), (Some(1), Some(2), None));
    let mut second = AsyncStream::on(&pool, |sink| {
        let mut item = 0;
        while sink.send(item) {
            item += 1;
        }
    });
    assert_eq!(next(&mut second), Some(0));
    drop(second);
    // The only worker is free again for the next stream.
    let mut third = AsyncStream::on(&pool, |sink| {
        sink.send("third");
    });
    assert_eq!(next(&mut third), Some("third"));
    assert!(pool.workers() <= 1);
}

#[test]
fn a_stream_dropped_before_its_first_item_never_starts() {
    let pool = Pool::new(1);
    let gate = Arc::new(AtomicBool::new(false));
    let release = gate.clone();
    let mut blocker = Blocking::on(&pool, move || {
        while !release.load(Ordering::SeqCst) {
            thread::sleep(Duration::from_millis(5));
        }
    });
    assert_eq!(poll_once(&mut blocker), Poll::Pending);
    let ran = Arc::new(AtomicBool::new(false));
    let flag = ran.clone();
    let mut stream = AsyncStream::on(&pool, move |sink| {
        flag.store(true, Ordering::SeqCst);
        sink.send(1);
    });
    let mut pending = Box::pin(stream.next());
    assert_eq!(pending.as_mut().poll(&mut Context::from_waker(&Waker::from(parker()))), Poll::Pending);
    drop(pending);

    drop(stream);
    gate.store(true, Ordering::SeqCst);
    block_on(blocker);
    block_on(Blocking::on(&pool, || ()));

    assert!(!ran.load(Ordering::SeqCst));
}
