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

// @block       pagination.link
// @summary     Finds the next page's URL in a Link header (RFC 8288): splits link-values at commas outside <...>, reads the rel parameter (quoted or not, several relation types allowed, compared case-insensitively) and returns the target of rel="next"; resolves it against the base URL.
// @versions    >=1.70
// @source      [1] https://www.rfc-editor.org/rfc/rfc8288#section-3
// @quote       [1] "The Link header field provides a means for serialising one or more links into HTTP headers."
// @quote       [1] "The rel parameter can, however, contain multiple link relation types."
// @quote       [1] "MUST be compared character by character in a case-insensitive fashion."
// @retrieved   2026-12-06
// @tests       tests/pagination.rs
// @requirement SDKL-PAGE-001

/// The URL of the link with relation type "next" in a Link header, or None.
pub fn next_link(header: Option<&str>) -> Option<String> {
    let mut rest = header?;
    while let Some(open) = rest.find('<') {
        let close = open + rest[open..].find('>')?;
        let target = &rest[open + 1..close];
        let after = &rest[close + 1..];
        let params_end = after.find(',').unwrap_or(after.len());
        for param in after[..params_end].split(';') {
            let Some((name, value)) = param.split_once('=') else { continue };
            if !name.trim().eq_ignore_ascii_case("rel") {
                continue;
            }
            if value.trim().trim_matches('"').split_whitespace().any(|kind| kind.eq_ignore_ascii_case("next")) {
                return Some(target.to_string());
            }
            break;
        }
        rest = &after[params_end..];
    }
    None
}

/// A URL from the API resolved against the base URL: absolute as is, "/path" on the base's origin, else after it.
pub fn resolve_url(base: &str, url: &str) -> String {
    let lower = url.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        return url.to_string();
    }
    if url.starts_with('/') {
        let scheme_end = base.find("://").map(|at| at + 3).unwrap_or(0);
        let origin_end = base[scheme_end..].find('/').map(|at| scheme_end + at).unwrap_or(base.len());
        return format!("{}{}", &base[..origin_end], url);
    }
    format!("{}/{}", base.trim_end_matches('/'), url)
}

// @end
