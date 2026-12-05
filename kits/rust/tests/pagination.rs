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
