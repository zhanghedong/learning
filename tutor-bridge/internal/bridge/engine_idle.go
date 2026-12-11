package bridge

import (
	"context"
	"sync"
	"time"
)

const minEngineIdleTimeout = 5 * time.Minute

// runWithEngineIdleTimeout bounds stalls without limiting the total time of an active answer.
func runWithEngineIdleTimeout(ctx context.Context, timeout time.Duration, run func(context.Context, func()) error) error {
	timeout = max(timeout, minEngineIdleTimeout)
	runCtx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)

	var mu sync.Mutex
	deadline := time.Now().Add(timeout)
	stopped := false
	var timer *time.Timer
	mu.Lock()
	timer = time.AfterFunc(timeout, func() {
		mu.Lock()
		defer mu.Unlock()
		if stopped {
			return
		}
		if remaining := time.Until(deadline); remaining > 0 {
			timer.Reset(remaining)
			return
		}
		cancel(context.DeadlineExceeded)
	})
	mu.Unlock()

	markProgress := func() {
		mu.Lock()
		defer mu.Unlock()
		deadline = time.Now().Add(timeout)
	}
	err := run(runCtx, markProgress)
	mu.Lock()
	stopped = true
	timer.Stop()
	mu.Unlock()
	if err != nil && context.Cause(runCtx) == context.DeadlineExceeded {
		return context.DeadlineExceeded
	}
	return err
}
