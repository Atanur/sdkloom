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

func TestNextLinkReadsRelNextAndResolveURLJoinsRelativeLinks(t *testing.T) {
	text := func(value string) *string { return &value }
	cases := map[string]string{
		`<https://a.test/x?page=2&s=a,b>; rel="next", <https://a.test/x?page=9>; rel="last"`:      "https://a.test/x?page=2&s=a,b",
		`<https://a.test/x?page=1>; rel="prev first", <https://a.test/x?page=3>; REL="Next last"`: "https://a.test/x?page=3",
		`</x?page=4>; title=more; rel=next`:                                                     "/x?page=4",
		`<https://a.test/x?page=1>; rel="prev"`:                                                 "",
	}
	for header, want := range cases {
		if got := NextLink(text(header)); got != want {
			t.Errorf("NextLink(%q) = %q, want %q", header, got, want)
		}
	}
	if NextLink(nil) != "" {
		t.Error("nil header")
	}
	for _, c := range [][3]string{{"https://a.test/v1/", "/v1/x?page=2", "https://a.test/v1/x?page=2"}, {"https://a.test/v1", "x?page=2", "https://a.test/v1/x?page=2"}, {"https://a.test/v1", "https://b.test/y", "https://b.test/y"}, {"https://a.test/v1", "//b.test/y", "https://b.test/y"}} {
		if got := ResolveURL(c[0], c[1]); got != c[2] {
			t.Errorf("ResolveURL(%q, %q) = %q", c[0], c[1], got)
		}
	}
}

func TestResolvePageURLRefusesAnotherOriginOrASchemeChangeUnlessAllowed(t *testing.T) {
	cases := []struct {
		base, target string
		allowed      []string
		want         string
	}{
		{"https://a.test/v1", "/v2?page=2", nil, "https://a.test/v2?page=2"},
		{"https://a.test/v1", "https://a.test/v2?page=2", nil, "https://a.test/v2?page=2"},
		{"https://a.test:443/v1", "https://a.test:443/v2", nil, "https://a.test:443/v2"},
		{"https://a.test", "https://b.test/y", []string{"https://b.test"}, "https://b.test/y"},
	}
	for _, c := range cases {
		got, err := ResolvePageURL(c.base, c.target, c.allowed)
		if err != nil || got != c.want {
			t.Errorf("ResolvePageURL(%q, %q, %v) = %q, %v", c.base, c.target, c.allowed, got, err)
		}
	}
	for _, c := range []struct{ base, target string }{
		{"https://a.test", "https://b.test/y"},
		{"https://a.test", "http://a.test/y"},
		{"https://a.test", "mailto:someone@example.com"},
	} {
		if got, err := ResolvePageURL(c.base, c.target, nil); err == nil {
			t.Errorf("ResolvePageURL(%q, %q) = %q, want an error", c.base, c.target, got)
		}
	}
}
