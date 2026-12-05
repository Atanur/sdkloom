// @requirement SDKL-PAGE-001
package sdkruntime

import (
	"context"
	"errors"
	"reflect"
	"testing"
)

func TestPagerYieldsEveryItemPageByPage(t *testing.T) {
	pages := map[string]struct {
		items []int
		next  string
	}{"": {[]int{1, 2}, "b"}, "b": {[]int{}, "c"}, "c": {[]int{3}, ""}}
	var fetched []string
	pager := NewPager(context.Background(), "", func(_ context.Context, cursor string) (string, error) {
		fetched = append(fetched, cursor)
		return cursor, nil
	}, func(cursor string) []int { return pages[cursor].items }, func(_ string, cursor string, _ []int) (string, bool) {
		next := pages[cursor].next
		return next, next != ""
	})

	all, err := pager.All()
	if err != nil || !reflect.DeepEqual(all, []int{1, 2, 3}) || !reflect.DeepEqual(fetched, []string{"", "b", "c"}) {
		t.Fatalf("items %v fetched %v err %v", all, fetched, err)
	}
}

func TestPagerFetchesLazilyAndStopsOnError(t *testing.T) {
	calls := 0
	pager := NewPager(context.Background(), 1, func(_ context.Context, page int) ([]int, error) {
		calls++
		if page == 2 {
			return nil, errors.New("page 2 failed")
		}
		return []int{page}, nil
	}, func(page []int) []int { return page }, func(page int, _ []int, _ []int) (int, bool) { return page + 1, true })
	if calls != 0 {
		t.Fatal("fetched before Next")
	}
	if !pager.Next() || pager.Item() != 1 || pager.Next() || pager.Err() == nil || pager.Err().Error() != "page 2 failed" || pager.Next() {
		t.Fatalf("calls %d err %v", calls, pager.Err())
	}
}
