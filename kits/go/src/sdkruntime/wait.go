// sdkloom Go kit: waiting for a long-running operation.
package sdkruntime

import (
	"context"
	"strconv"
)

// @block       lro.wait
// @summary     Waits for a long-running operation: polls until the result says the work is done, sleeping on the client's clock between polls (a wait the context ends), stops when the context is done, and returns *WaitTimeoutError when the next poll would come after the deadline.
// @versions    >=1.18
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.3.3
// @quote       [1] "The 202 (Accepted) status code indicates that the request has been accepted for processing, but the processing has not been completed."
// @retrieved   2026-12-06
// @tests       tests/wait_test.go
// @requirement SDKL-WAIT-001

// WaitTimeoutError means the work did not finish within the wait's timeout; Last is the last result read.
type WaitTimeoutError struct {
	Message string
	Last    any
}

func (e *WaitTimeoutError) Error() string {
	return e.Message
}

// WaitUntil polls until done(result); the first result comes from starting the work.
func WaitUntil[R any](ctx context.Context, first R, poll func(R) (R, error), done func(R) bool, clock Clock, intervalMs, timeoutMs int64) (R, error) {
	deadline := clock.Now() + timeoutMs
	current := first
	for !done(current) {
		if clock.Now()+intervalMs > deadline {
			return current, &WaitTimeoutError{Message: "the work did not finish within " + strconv.FormatInt(timeoutMs, 10) + " ms", Last: current}
		}
		if ctx != nil && ctx.Err() != nil {
			return current, ctx.Err()
		}
		if err := SleepOn(ctx, clock, intervalMs); err != nil {
			return current, err
		}
		next, err := poll(current)
		if err != nil {
			return current, err
		}
		current = next
	}
	return current, nil
}

// @end
