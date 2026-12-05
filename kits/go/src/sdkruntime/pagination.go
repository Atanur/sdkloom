// sdkloom Go kit: iterating over every item of a paginated operation.
package sdkruntime

import "context"

// @block       pagination.iterate
// @summary     Walks the pages of a paginated operation lazily, like bufio.Scanner: Next fetches pages as needed and reports whether there is an item, Item returns it, Err reports why iteration stopped early.
// @versions    >=1.18
// @source      [1] https://pkg.go.dev/bufio#Scanner
// @quote       [1] "Scanner provides a convenient interface for reading data such as a file of newline-delimited lines of text."
// @retrieved   2026-12-05
// @tests       tests/pagination_test.go
// @requirement SDKL-PAGE-001

// Pager iterates over every item of every page:
//
//	pager := client.ListPaymentsAll(ctx, params)
//	for pager.Next() {
//		use(pager.Item())
//	}
//	if err := pager.Err(); err != nil { … }
type Pager[T any] struct {
	fetch   func() ([]T, error)
	items   []T
	current T
	err     error
	done    bool
}

// NewPager starts at the first call's parameters; next returns the following call's parameters, or false after the
// last page. Nothing is fetched until Next is called.
func NewPager[P, R, T any](ctx context.Context, first P, fetch func(context.Context, P) (R, error), items func(R) []T, next func(P, R, []T) (P, bool)) *Pager[T] {
	params, more := first, true
	return &Pager[T]{fetch: func() ([]T, error) {
		if !more {
			return nil, nil
		}
		page, err := fetch(ctx, params)
		if err != nil {
			return nil, err
		}
		found := items(page)
		params, more = next(params, page, found)
		if len(found) == 0 && more {
			// An empty page that still names a next one: keep going.
			return []T{}, nil
		}
		return found, nil
	}}
}

// Next advances to the next item, fetching pages as needed; it returns false at the end or after an error.
func (p *Pager[T]) Next() bool {
	for len(p.items) == 0 {
		if p.done {
			return false
		}
		found, err := p.fetch()
		if err != nil {
			p.err, p.done = err, true
			return false
		}
		if found == nil {
			p.done = true
			return false
		}
		p.items = found
	}
	p.current, p.items = p.items[0], p.items[1:]
	return true
}

// Item is the item Next moved to.
func (p *Pager[T]) Item() T {
	return p.current
}

// Err is the error that ended the iteration, or nil.
func (p *Pager[T]) Err() error {
	return p.err
}

// All reads every remaining item.
func (p *Pager[T]) All() ([]T, error) {
	var all []T
	for p.Next() {
		all = append(all, p.Item())
	}
	return all, p.Err()
}

// @end
