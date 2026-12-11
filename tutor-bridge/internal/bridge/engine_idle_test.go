package bridge

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

func TestEngineIdleTimeoutAllowsLongAnswers(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		events := []string{
			`{"type":"response.reasoning_summary_text.delta","delta":"正在推导"}`,
			`{"type":"response.output_text.delta","delta":"第一步。"}`,
			`{"type":"response.output_text.delta","delta":"第二步。"}`,
		}
		runner := NewResponsesHTTPRunner(ResponsesHTTPConfig{
			Timeout: 2 * time.Minute,
			HTTPClient: &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				reader, writer := io.Pipe()
				go func() {
					defer writer.Close()
					for _, event := range events {
						time.Sleep(4 * time.Minute)
						if _, err := io.WriteString(writer, "data: "+event+"\n\n"); err != nil {
							return
						}
					}
				}()
				context.AfterFunc(req.Context(), func() { _ = writer.CloseWithError(req.Context().Err()) })
				return &http.Response{
					StatusCode: http.StatusOK,
					Body:       reader,
				}, nil
			})},
		})
		var answer strings.Builder
		err := runner.Run(t.Context(), ServerFrame{}, "", func(string, string) {}, func(delta string) {
			answer.WriteString(delta)
		})
		if err != nil {
			t.Fatalf("answer with ongoing progress was interrupted: %v", err)
		}
		if got := answer.String(); got != "第一步。第二步。" {
			t.Fatalf("unexpected answer: %q", got)
		}
	})
}

func TestEngineIdleTimeoutStopsStalledAnswers(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		started := time.Now()
		err := runWithEngineIdleTimeout(t.Context(), 0, func(ctx context.Context, markProgress func()) error {
			time.Sleep(4 * time.Minute)
			markProgress()
			<-ctx.Done()
			return ctx.Err()
		})
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("want stalled answer to time out, got %v", err)
		}
		if elapsed := time.Since(started); elapsed != 9*time.Minute {
			t.Fatalf("stalled answer stopped after %v, want 9 minutes", elapsed)
		}
	})
}

func TestEngineIdleTimeoutPreservesCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	err := runWithEngineIdleTimeout(ctx, 0, func(runCtx context.Context, _ func()) error {
		cancel()
		return runCtx.Err()
	})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("want cancellation, got %v", err)
	}
}
