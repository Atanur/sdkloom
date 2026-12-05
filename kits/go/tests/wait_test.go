// @requirement SDKL-WAIT-001
package sdkruntime

import (
	"context"
	"errors"
	"reflect"
	"testing"
)

func TestWaitUntilPollsOnTheClockUntilDone(t *testing.T) {
	clock := NewFakeClock(0)
	states := []string{"running", "running", "done"}
	var polled []string
	result, err := WaitUntil(context.Background(), "pending", func(string) (string, error) {
		status := states[0]
		states = states[1:]
		polled = append(polled, status)
		return status, nil
	}, func(current string) bool { return current == "done" }, clock, 500, 10000)
	if err != nil || result != "done" || !reflect.DeepEqual(polled, []string{"running", "running", "done"}) || clock.Now() != 1500 {
		t.Fatalf("%q %v %v %d", result, err, polled, clock.Now())
	}
	immediate, err := WaitUntil(context.Background(), "done", func(string) (string, error) { t.Fatal("polled"); return "", nil }, func(current string) bool { return current == "done" }, clock, 500, 10000)
	if err != nil || immediate != "done" {
		t.Fatal(immediate, err)
	}
}

func TestWaitUntilTimesOutKeepingTheLastResultAndStopsOnACancelledContext(t *testing.T) {
	clock := NewFakeClock(0)
	polls := 0
	_, err := WaitUntil(context.Background(), "pending", func(string) (string, error) {
		polls++
		return "running", nil
	}, func(string) bool { return false }, clock, 400, 1000)
	var timeout *WaitTimeoutError
	if !errors.As(err, &timeout) || timeout.Last != "running" || polls != 2 || clock.Now() != 800 {
		t.Fatalf("%v %d %d", err, polls, clock.Now())
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := WaitUntil(ctx, "pending", func(string) (string, error) { return "running", nil }, func(string) bool { return false }, clock, 400, 1000); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}
