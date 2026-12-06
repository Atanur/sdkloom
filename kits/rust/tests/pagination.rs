// @requirement SDKL-PAGE-001
use sdkruntime::runtime::{Error, Pager};
use std::cell::RefCell;

#[test]
fn yields_every_item_page_by_page_until_there_is_no_next_page() {
    let fetched = RefCell::new(Vec::new());
    let pager = Pager::new(
        String::new(),
        |cursor: &String| -> Result<String, Error> {
            fetched.borrow_mut().push(cursor.clone());
            Ok(cursor.clone())
        },
        |_, cursor: String| match cursor.as_str() {
            "" => (vec![1, 2], Some("b".to_string())),
            "b" => (vec![], Some("c".to_string())),
            _ => (vec![3], None),
        },
    );

    let items: Result<Vec<i64>, Error> = pager.collect();

    assert_eq!(items.unwrap(), vec![1, 2, 3]);
    assert_eq!(*fetched.borrow(), vec!["", "b", "c"]);
}

#[test]
fn fetches_lazily_and_ends_after_an_error() {
    let calls = RefCell::new(0);
    let mut pager = Pager::new(
        1_i64,
        |page: &i64| -> Result<i64, Error> {
            *calls.borrow_mut() += 1;
            if *page == 2 {
                Err(Error::thrown("page 2 failed"))
            } else {
                Ok(*page)
            }
        },
        |page, found| (vec![found], Some(page + 1)),
    );
    assert_eq!(*calls.borrow(), 0);

    assert_eq!(pager.next().unwrap().unwrap(), 1);
    assert_eq!(pager.next().unwrap().unwrap_err().to_string(), "page 2 failed");
    assert!(pager.next().is_none());
    assert_eq!(*calls.borrow(), 2);
}

#[test]
fn next_link_reads_rel_next_and_resolve_url_joins_relative_links() {
    use sdkruntime::runtime::pagination::{next_link, resolve_url};
    assert_eq!(next_link(Some("<https://a.test/x?page=2&s=a,b>; rel=\"next\", <https://a.test/x?page=9>; rel=\"last\"")).as_deref(), Some("https://a.test/x?page=2&s=a,b"));
    assert_eq!(next_link(Some("<https://a.test/x?page=1>; rel=\"prev first\", <https://a.test/x?page=3>; REL=\"Next last\"")).as_deref(), Some("https://a.test/x?page=3"));
    assert_eq!(next_link(Some("</x?page=4>; title=more; rel=next")).as_deref(), Some("/x?page=4"));
    assert_eq!(next_link(Some("<https://a.test/x?page=1>; rel=\"prev\"")), None);
    assert_eq!(next_link(None), None);
    assert_eq!(resolve_url("https://a.test/v1/", "/v1/x?page=2"), "https://a.test/v1/x?page=2");
    assert_eq!(resolve_url("https://a.test/v1", "x?page=2"), "https://a.test/v1/x?page=2");
    assert_eq!(resolve_url("https://a.test/v1", "https://b.test/y"), "https://b.test/y");
    assert_eq!(resolve_url("https://a.test/v1", "//b.test/y"), "https://b.test/y");
}

#[test]
fn resolve_page_url_refuses_another_origin_or_a_scheme_change_unless_allowed() {
    use sdkruntime::runtime::pagination::resolve_page_url;
    assert_eq!(resolve_page_url("https://a.test/v1", "/v2?page=2", &[]).unwrap(), "https://a.test/v2?page=2");
    assert_eq!(resolve_page_url("https://a.test/v1", "https://a.test/v2?page=2", &[]).unwrap(), "https://a.test/v2?page=2");
    assert_eq!(resolve_page_url("https://a.test:443/v1", "https://a.test:443/v2", &[]).unwrap(), "https://a.test:443/v2");
    assert_eq!(resolve_page_url("https://a.test", "https://b.test/y", &["https://b.test".to_string()]).unwrap(), "https://b.test/y");
    assert!(resolve_page_url("https://a.test", "https://b.test/y", &[]).is_err());
    assert!(resolve_page_url("https://a.test", "http://a.test/y", &[]).is_err());
    assert!(resolve_page_url("https://a.test", "mailto:someone@example.com", &[]).is_err());
}
