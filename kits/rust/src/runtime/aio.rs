// sdkloom Rust kit: blocking calls as futures, with the standard library only.

use std::any::Any;
use std::collections::VecDeque;
use std::future::Future;
use std::panic::{catch_unwind, resume_unwind, AssertUnwindSafe};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, OnceLock};
use std::task::{Context, Poll, Waker};
use std::time::Duration;

// @block       aio.blocking
// @summary     Runs blocking work as a Future without an async runtime, on a bounded pool of worker threads (default 8, started lazily, one pool shared by every async client, work queued in order): the first poll queues the work and registers the task's Waker, a worker stores the result (or the panic) and wakes the task. Any executor can await it (tokio, async-std, a hand-written block_on). Dropping the future before a worker started its work cancels it (the work is skipped); work already running cannot be interrupted, its result is discarded, and a retry wait inside it ends early and fails as cancelled.
// @versions    >=1.70
// @source      [1] https://doc.rust-lang.org/std/future/trait.Future.html
// @quote       [1] "A future represents an asynchronous computation, commonly obtained by use of async."
// @source      [2] https://doc.rust-lang.org/std/task/struct.Waker.html
// @quote       [2] "A Waker is a handle for waking up a task by notifying its executor that it is ready to be run."
// @source      [3] https://doc.rust-lang.org/std/thread/fn.spawn.html
// @quote       [3] "Spawns a new thread, returning a JoinHandle for it."
// @source      [4] https://doc.rust-lang.org/std/panic/fn.catch_unwind.html
// @quote       [4] "Invokes a closure, capturing the cause of an unwinding panic if one occurs."
// @source      [5] https://doc.rust-lang.org/std/sync/struct.Condvar.html
// @quote       [5] "Condition variables represent the ability to block a thread such that it consumes no CPU time while waiting for an event to occur."
// @retrieved   2026-12-11
// @tests       tests/aio.rs
// @requirement SDKL-ASYNC-001
// @requirement SDKL-LIFE-002

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

type Panic = Box<dyn Any + Send>;
type Job = Box<dyn FnOnce() + Send>;

/// Worker threads a pool starts at most, unless the pool is made with another number.
pub const DEFAULT_WORKERS: usize = 8;
/// A worker that found nothing to do for this long ends.
const IDLE_EXIT: Duration = Duration::from_secs(30);

struct PoolState {
    queue: VecDeque<Job>,
    workers: usize,
    idle: usize,
}

struct PoolShared {
    state: Mutex<PoolState>,
    wake: Condvar,
    max_workers: usize,
}

/// A bounded set of worker threads, started when work arrives and ended when idle; work beyond the bound waits in a queue.
#[derive(Clone)]
pub struct Pool {
    shared: Arc<PoolShared>,
}

fn work(shared: Arc<PoolShared>) {
    let mut state = locked(&shared.state);
    loop {
        if let Some(job) = state.queue.pop_front() {
            drop(state);
            // Jobs report their own panics; one that escapes must not end the worker.
            let _ = catch_unwind(AssertUnwindSafe(job));
            state = locked(&shared.state);
            continue;
        }
        state.idle += 1;
        let (next, waited) = shared.wake.wait_timeout(state, IDLE_EXIT).unwrap_or_else(|poisoned| poisoned.into_inner());
        state = next;
        state.idle -= 1;
        if waited.timed_out() && state.queue.is_empty() {
            state.workers -= 1;
            return;
        }
    }
}

impl Pool {
    /// A pool of at most `max_workers` threads (at least one).
    pub fn new(max_workers: usize) -> Pool {
        Pool { shared: Arc::new(PoolShared { state: Mutex::new(PoolState { queue: VecDeque::new(), workers: 0, idle: 0 }), wake: Condvar::new(), max_workers: max_workers.max(1) }) }
    }

    /// The pool every async client shares, DEFAULT_WORKERS threads.
    pub fn global() -> Pool {
        static GLOBAL: OnceLock<Pool> = OnceLock::new();
        GLOBAL.get_or_init(|| Pool::new(DEFAULT_WORKERS)).clone()
    }

    /// The most threads this pool starts.
    pub fn max_workers(&self) -> usize {
        self.shared.max_workers
    }

    /// The threads running now.
    pub fn workers(&self) -> usize {
        locked(&self.shared.state).workers
    }

    /// Queues a job; starts a worker for it unless an idle one will take it or the pool is at its bound. Panics if the
    /// operating system cannot create a thread, like std::thread::spawn.
    fn submit(&self, job: Job) {
        let mut state = locked(&self.shared.state);
        state.queue.push_back(job);
        if state.queue.len() > state.idle && state.workers < self.shared.max_workers {
            state.workers += 1;
            drop(state);
            let shared = self.shared.clone();
            std::thread::spawn(move || work(shared));
        } else {
            drop(state);
            self.shared.wake.notify_one();
        }
    }
}

struct Slot<T> {
    outcome: Option<Result<T, Panic>>,
    waker: Option<Waker>,
}

/// The result of blocking work running on a pool worker. Nothing runs until the first poll; dropping the future
/// before a worker started the work skips it, and does not stop work already running (its result is discarded).
pub struct Blocking<T> {
    work: Option<Box<dyn FnOnce() -> T + Send>>,
    slot: Arc<Mutex<Slot<T>>>,
    finished: bool,
    pool: Pool,
    cancelled: Arc<AtomicBool>,
}

impl<T: Send + 'static> Blocking<T> {
    /// Work for the shared pool.
    pub fn new(work: impl FnOnce() -> T + Send + 'static) -> Blocking<T> {
        Blocking::on(&Pool::global(), work)
    }

    /// Work for a pool of your own.
    pub fn on(pool: &Pool, work: impl FnOnce() -> T + Send + 'static) -> Blocking<T> {
        Blocking { work: Some(Box::new(work)), slot: Arc::new(Mutex::new(Slot { outcome: None, waker: None })), finished: false, pool: pool.clone(), cancelled: Arc::new(AtomicBool::new(false)) }
    }
}

impl<T> Drop for Blocking<T> {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }
}

impl<T: Send + 'static> Future for Blocking<T> {
    type Output = T;

    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<T> {
        let this = self.get_mut();
        assert!(!this.finished, "Blocking polled after it completed");
        {
            let mut slot = locked(&this.slot);
            if let Some(outcome) = slot.outcome.take() {
                drop(slot);
                this.finished = true;
                return Poll::Ready(outcome.unwrap_or_else(|cause| resume_unwind(cause)));
            }
            if !slot.waker.as_ref().is_some_and(|waker| waker.will_wake(cx.waker())) {
                slot.waker = Some(cx.waker().clone());
            }
        }
        if let Some(work) = this.work.take() {
            let slot = this.slot.clone();
            let cancelled = this.cancelled.clone();
            this.pool.submit(Box::new(move || {
                if cancelled.load(Ordering::SeqCst) {
                    return;
                }
                let outcome = catch_unwind(AssertUnwindSafe(|| super::retry::with_cancellation(cancelled.clone(), work)));
                let waker = {
                    let mut slot = locked(&slot);
                    slot.outcome = Some(outcome);
                    slot.waker.take()
                };
                if let Some(waker) = waker {
                    waker.wake();
                }
            }));
        }
        Poll::Pending
    }
}

// @end

// @block       aio.stream
// @summary     An asynchronous sequence of items produced by blocking code on a worker of the shared pool, handed over one item per request: the worker produces the next item only after the consumer awaits next(), waits on a Condvar in between (so an open stream occupies one worker until it ends or is dropped), stops when the stream is dropped (a stream dropped before its first item never starts), and a panic is raised to the consumer. This keeps lazy iteration (pages are fetched as the consumer asks) without async iterators, which std does not have yet.
// @versions    >=1.70
// @source      [1] https://doc.rust-lang.org/std/sync/struct.Condvar.html
// @quote       [1] "Condition variables represent the ability to block a thread such that it consumes no CPU time while waiting for an event to occur."
// @source      [2] https://doc.rust-lang.org/std/task/struct.Waker.html
// @quote       [2] "A Waker is a handle for waking up a task by notifying its executor that it is ready to be run."
// @retrieved   2026-12-11
// @tests       tests/aio.rs
// @requirement SDKL-ASYNC-001

struct Link<T> {
    item: Option<T>,
    wanted: bool,
    finished: bool,
    closed: bool,
    panic: Option<Panic>,
    waker: Option<Waker>,
}

struct Shared<T> {
    link: Mutex<Link<T>>,
    demand: Condvar,
    /// Set when the stream is dropped; retry waits of the producing work watch it.
    cancelled: Arc<AtomicBool>,
}

/// Where the producing thread puts items.
pub struct Sink<T> {
    shared: Arc<Shared<T>>,
}

impl<T> Sink<T> {
    /// Hands one item over, then waits until the consumer asks for the next. False when the stream was dropped: stop.
    pub fn send(&self, item: T) -> bool {
        let mut link = locked(&self.shared.link);
        if link.closed {
            return false;
        }
        link.item = Some(item);
        link.wanted = false;
        let waker = link.waker.take();
        drop(link);
        if let Some(waker) = waker {
            waker.wake();
        }
        let mut link = locked(&self.shared.link);
        loop {
            if link.closed {
                return false;
            }
            if link.wanted {
                return true;
            }
            link = self.shared.demand.wait(link).unwrap_or_else(|poisoned| poisoned.into_inner());
        }
    }
}

/// Items produced by blocking code on a pool worker; nothing runs until the first next() is awaited. An open stream
/// keeps its worker until the work returns or the stream is dropped, so as many open streams as the pool has workers
/// leave nothing for other calls.
pub struct AsyncStream<T> {
    shared: Arc<Shared<T>>,
    work: Option<Box<dyn FnOnce(&Sink<T>) + Send>>,
    pool: Pool,
}

impl<T: Send + 'static> AsyncStream<T> {
    /// work runs on a worker of the shared pool and gives items to the sink; it ends the stream by returning.
    pub fn new(work: impl FnOnce(&Sink<T>) + Send + 'static) -> AsyncStream<T> {
        AsyncStream::on(&Pool::global(), work)
    }

    /// Like `new`, on a pool of your own.
    pub fn on(pool: &Pool, work: impl FnOnce(&Sink<T>) + Send + 'static) -> AsyncStream<T> {
        let link = Link { item: None, wanted: false, finished: false, closed: false, panic: None, waker: None };
        let shared = Shared { link: Mutex::new(link), demand: Condvar::new(), cancelled: Arc::new(AtomicBool::new(false)) };
        AsyncStream { shared: Arc::new(shared), work: Some(Box::new(work)), pool: pool.clone() }
    }

}

impl<T> AsyncStream<T> {
    /// The next item, or None when the work has returned.
    pub fn next(&mut self) -> Next<'_, T> {
        Next { stream: self }
    }
}

impl<T> Drop for AsyncStream<T> {
    fn drop(&mut self) {
        locked(&self.shared.link).closed = true;
        self.shared.cancelled.store(true, Ordering::SeqCst);
        self.shared.demand.notify_all();
    }
}

/// The future next() returns.
pub struct Next<'a, T> {
    stream: &'a mut AsyncStream<T>,
}

impl<'a, T: Send + 'static> Future for Next<'a, T> {
    type Output = Option<T>;

    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<T>> {
        let stream = &mut *self.get_mut().stream;
        {
            let mut link = locked(&stream.shared.link);
            if let Some(item) = link.item.take() {
                return Poll::Ready(Some(item));
            }
            if let Some(cause) = link.panic.take() {
                drop(link);
                resume_unwind(cause);
            }
            if link.finished {
                return Poll::Ready(None);
            }
            link.wanted = true;
            if !link.waker.as_ref().is_some_and(|waker| waker.will_wake(cx.waker())) {
                link.waker = Some(cx.waker().clone());
            }
        }
        stream.shared.demand.notify_all();
        if let Some(work) = stream.work.take() {
            let sink = Sink { shared: stream.shared.clone() };
            stream.pool.submit(Box::new(move || {
                if sink.shared.cancelled.load(Ordering::SeqCst) {
                    return;
                }
                let cancelled = sink.shared.cancelled.clone();
                let outcome = catch_unwind(AssertUnwindSafe(|| super::retry::with_cancellation(cancelled, || work(&sink))));
                let waker = {
                    let mut link = locked(&sink.shared.link);
                    link.finished = true;
                    link.panic = outcome.err();
                    link.waker.take()
                };
                if let Some(waker) = waker {
                    waker.wake();
                }
            }));
        }
        Poll::Pending
    }
}

// @end
