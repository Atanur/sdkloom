// @requirement SDKL-ASYNC-001
use sdkruntime::runtime::aio::{AsyncStream, Blocking};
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

