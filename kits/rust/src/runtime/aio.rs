// sdkloom Rust kit: blocking calls as futures, with the standard library only.

use std::any::Any;
use std::future::Future;
use std::panic::{catch_unwind, resume_unwind, AssertUnwindSafe};
use std::pin::Pin;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::task::{Context, Poll, Waker};

// @block       aio.blocking
// @summary     Runs blocking work as a Future without an async runtime: the first poll starts one std::thread for the work and registers the task's Waker, the thread stores the result (or the panic) and wakes the task. Any executor can await it (tokio, async-std, a hand-written block_on). The call is not cancelled when the future is dropped.
// @versions    >=1.70
// @source      [1] https://doc.rust-lang.org/std/future/trait.Future.html
// @quote       [1] "A future represents an asynchronous computation, commonly obtained by use of async."
// @source      [2] https://doc.rust-lang.org/std/task/struct.Waker.html
// @quote       [2] "A Waker is a handle for waking up a task by notifying its executor that it is ready to be run."
// @source      [3] https://doc.rust-lang.org/std/thread/fn.spawn.html
// @quote       [3] "Spawns a new thread, returning a JoinHandle for it."
// @source      [4] https://doc.rust-lang.org/std/panic/fn.catch_unwind.html
// @quote       [4] "Invokes a closure, capturing the cause of an unwinding panic if one occurs."
// @retrieved   2026-12-06
// @tests       tests/aio.rs
// @requirement SDKL-ASYNC-001

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

type Panic = Box<dyn Any + Send>;

struct Slot<T> {
    outcome: Option<Result<T, Panic>>,
    waker: Option<Waker>,
}

/// The result of blocking work running on its own thread. Nothing runs until the first poll; dropping the future does
/// not stop work already started. Panics if the operating system cannot create a thread, like std::thread::spawn.
pub struct Blocking<T> {
    work: Option<Box<dyn FnOnce() -> T + Send>>,
    slot: Arc<Mutex<Slot<T>>>,
    finished: bool,
}

impl<T: Send + 'static> Blocking<T> {
    pub fn new(work: impl FnOnce() -> T + Send + 'static) -> Blocking<T> {
        Blocking { work: Some(Box::new(work)), slot: Arc::new(Mutex::new(Slot { outcome: None, waker: None })), finished: false }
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
            std::thread::spawn(move || {
                let outcome = catch_unwind(AssertUnwindSafe(work));
                let waker = {
                    let mut slot = locked(&slot);
                    slot.outcome = Some(outcome);
                    slot.waker.take()
                };
                if let Some(waker) = waker {
                    waker.wake();
                }
            });
        }
        Poll::Pending
    }
}

// @end

// @block       aio.stream
// @summary     An asynchronous sequence of items produced by blocking code on one thread, handed over one item per request: the thread produces the next item only after the consumer awaits next(), waits on a Condvar in between, stops when the stream is dropped, and a panic is raised to the consumer. This keeps lazy iteration (pages are fetched as the consumer asks) without async iterators, which std does not have yet.
// @versions    >=1.70
// @source      [1] https://doc.rust-lang.org/std/sync/struct.Condvar.html
// @quote       [1] "Condition variables represent the ability to block a thread such that it consumes no CPU time while waiting for an event to occur."
// @source      [2] https://doc.rust-lang.org/std/task/struct.Waker.html
// @quote       [2] "A Waker is a handle for waking up a task by notifying its executor that it is ready to be run."
// @retrieved   2026-12-06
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

/// Items produced by blocking code; nothing runs until the first next() is awaited. Panics if the operating system
/// cannot create a thread.
pub struct AsyncStream<T> {
    shared: Arc<Shared<T>>,
    work: Option<Box<dyn FnOnce(&Sink<T>) + Send>>,
}

impl<T: Send + 'static> AsyncStream<T> {
    /// work runs on its own thread and gives items to the sink; it ends the stream by returning.
    pub fn new(work: impl FnOnce(&Sink<T>) + Send + 'static) -> AsyncStream<T> {
        let link = Link { item: None, wanted: false, finished: false, closed: false, panic: None, waker: None };
        AsyncStream { shared: Arc::new(Shared { link: Mutex::new(link), demand: Condvar::new() }), work: Some(Box::new(work)) }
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
            std::thread::spawn(move || {
                let outcome = catch_unwind(AssertUnwindSafe(|| work(&sink)));
                let waker = {
                    let mut link = locked(&sink.shared.link);
                    link.finished = true;
                    link.panic = outcome.err();
                    link.waker.take()
                };
                if let Some(waker) = waker {
                    waker.wake();
                }
            });
        }
        Poll::Pending
    }
}

// @end
