// sdkloom Go kit: iterating over every item of a paginated operation.
package sdkruntime

import (
	"context"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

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

// @block       pagination.link
// @summary     Finds the next page's URL in a Link header (RFC 8288): splits link-values at commas outside <...>, reads the rel parameter (quoted or not, several relation types allowed, compared case-insensitively) and returns the target of rel="next"; resolves it against the base URL, refusing an origin other than the base's unless allow-listed.
// @versions    >=1.18
// @source      [1] https://www.rfc-editor.org/rfc/rfc8288#section-3
// @quote       [1] "The Link header field provides a means for serialising one or more links into HTTP headers."
// @quote       [1] "The rel parameter can, however, contain multiple link relation types."
// @quote       [1] "MUST be compared character by character in a case-insensitive fashion."
// @source      [2] https://developer.mozilla.org/en-US/docs/Web/API/URL/origin
// @quote       [2] "For URLs using the ftp:, http:, https:, ws:, and wss: schemes, the protocol followed by //, followed by the host. Same as host, the port is only included if it's not the default for the protocol."
// @retrieved   2026-12-06
// @tests       tests/pagination_test.go
// @requirement SDKL-PAGE-001

var (
	linkValue   = regexp.MustCompile(`<([^>]*)>([^,]*)`)
	absoluteURL = regexp.MustCompile(`(?i)^https?://`)
	otherScheme = regexp.MustCompile(`(?i)^[a-z][a-z0-9+.-]*:`)
	originOf    = regexp.MustCompile(`(?i)^(https?://[^/]+)`)
	schemeOf    = regexp.MustCompile(`(?i)^(https?:)`)
)

// NextLink returns the URL of the link with relation type "next" in a Link header, or "".
func NextLink(header *string) string {
	if header == nil {
		return ""
	}
	for _, match := range linkValue.FindAllStringSubmatch(*header, -1) {
		for _, param := range strings.Split(match[2], ";") {
			name, value, found := strings.Cut(param, "=")
			if !found || !strings.EqualFold(strings.TrimSpace(name), "rel") {
				continue
			}
			for _, kind := range strings.Fields(strings.ToLower(strings.Trim(strings.TrimSpace(value), `"`))) {
				if kind == "next" {
					return match[1]
				}
			}
			break
		}
	}
	return ""
}

// ResolveURL resolves a URL from the API against the base URL: absolute as is, "//host/path" on the base's scheme,
// "/path" on the base's origin, else after it.
func ResolveURL(base, url string) string {
	switch {
	case absoluteURL.MatchString(url):
		return url
	case strings.HasPrefix(url, "//"):
		return schemeOf.FindString(base) + url
	case strings.HasPrefix(url, "/"):
		return originOf.FindString(base) + url
	default:
		return strings.TrimRight(base, "/") + "/" + url
	}
}

// HTTPOrigin is a URL's origin (scheme://host[:port], default port omitted), or "" when it is not an absolute http(s)
// URL.
func HTTPOrigin(raw string) string {
	parsed, err := url.Parse(raw)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return ""
	}
	host := strings.ToLower(parsed.Hostname())
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	port := parsed.Port()
	if port == "" || (parsed.Scheme == "http" && port == "80") || (parsed.Scheme == "https" && port == "443") {
		return parsed.Scheme + "://" + host
	}
	return parsed.Scheme + "://" + host + ":" + port
}

// ResolvePageURL resolves the next page's URL in a Link header against the base URL. A URL on another origin, or one
// that changes the scheme, is refused with an ArgumentError unless its origin is in allowedOrigins: a Link header from
// a proxy or a compromised server must not carry the request's credentials anywhere else.
func ResolvePageURL(base, target string, allowedOrigins []string) (string, error) {
	if otherScheme.MatchString(target) && !absoluteURL.MatchString(target) {
		return "", &ArgumentError{Message: "pagination URL " + strconv.Quote(target) + " is not an absolute http(s) URL"}
	}
	resolved := ResolveURL(base, target)
	origin := HTTPOrigin(resolved)
	if origin == "" {
		return "", &ArgumentError{Message: "pagination URL " + strconv.Quote(target) + " is not an absolute http(s) URL"}
	}
	baseOrigin := HTTPOrigin(base)
	if baseOrigin == "" {
		return "", &ArgumentError{Message: "base URL " + strconv.Quote(base) + " is not an absolute http(s) URL"}
	}
	if origin != baseOrigin {
		for _, allowed := range allowedOrigins {
			if HTTPOrigin(allowed) == origin {
				return resolved, nil
			}
		}
		return "", &ArgumentError{Message: "pagination URL " + resolved + " is on " + origin + "; add " + origin + " to AllowedPaginationOrigins to follow it"}
	}
	return resolved, nil
}

// @end
