// sdkloom Rust kit: iterating over every item of a paginated operation.

use super::errors::Error;
use std::collections::VecDeque;

// @block       pagination.iterate
// @summary     Walks the pages of a paginated operation lazily as an Iterator of Result: fetches a page when its items run out, splits it into items and the next call's parameters (None ends), and ends after the first error.
// @versions    >=1.70
// @source      [1] https://doc.rust-lang.org/std/iter/trait.Iterator.html
// @quote       [1] "A trait for dealing with iterators."
// @retrieved   2026-12-05
// @tests       tests/pagination.rs
// @requirement SDKL-PAGE-001

type NextPage<'a, T> = Box<dyn FnMut() -> Option<Result<Vec<T>, Error>> + 'a>;

/// Every item of every page: `for item in client.list_payments_all(&params) { let item = item?; … }`.
pub struct Pager<'a, T> {
    next_page: NextPage<'a, T>,
    buffer: VecDeque<T>,
    done: bool,
}

impl<'a, T> Pager<'a, T> {
    /// Starts at the first call's parameters; step splits a page into its items and the next call's parameters.
    /// Nothing is fetched until the first item is asked for.
    pub fn new<P: 'a, R: 'a>(first: P, fetch: impl Fn(&P) -> Result<R, Error> + 'a, step: impl Fn(&P, R) -> (Vec<T>, Option<P>) + 'a) -> Pager<'a, T> {
        let mut params = Some(first);
        let next_page = move || {
            let current = params.take()?;
            Some(fetch(&current).map(|page| {
                let (items, next) = step(&current, page);
                params = next;
                items
            }))
        };
        Pager { next_page: Box::new(next_page), buffer: VecDeque::new(), done: false }
    }
}

impl<'a, T> Iterator for Pager<'a, T> {
    type Item = Result<T, Error>;

    fn next(&mut self) -> Option<Result<T, Error>> {
        loop {
            if let Some(item) = self.buffer.pop_front() {
                return Some(Ok(item));
            }
            if self.done {
                return None;
            }
            match (self.next_page)() {
                None => {
                    self.done = true;
                    return None;
                }
                Some(Err(error)) => {
                    self.done = true;
                    return Some(Err(error));
                }
                Some(Ok(items)) => self.buffer.extend(items),
            }
        }
    }
}

// @end
