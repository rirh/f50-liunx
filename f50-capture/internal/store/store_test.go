package store

import (
	"context"
	"testing"
	"time"
)

func TestStoreRingBufferAndEviction(t *testing.T) {
	s := New(3)

	ids := make([]uint64, 5)
	for i := 0; i < 5; i++ {
		ids[i] = s.Create(&FlowDetail{
			FlowSummary: FlowSummary{
				Scheme: "http",
				Method: "GET",
				Host:   "example.com",
				Path:   "/",
			},
		})
	}

	stats := s.Stats()
	if stats.Buffered != 3 {
		t.Fatalf("Buffered = %d, want 3", stats.Buffered)
	}
	if stats.TotalCaptured != 5 {
		t.Fatalf("TotalCaptured = %d, want 5", stats.TotalCaptured)
	}

	// First two flows should have been evicted
	if _, ok := s.Get(ids[0]); ok {
		t.Fatalf("expected flow %d to be evicted", ids[0])
	}
	if _, ok := s.Get(ids[1]); ok {
		t.Fatalf("expected flow %d to be evicted", ids[1])
	}
	if _, ok := s.Get(ids[2]); !ok {
		t.Fatalf("expected flow %d to be retained", ids[2])
	}

	// Update bumps seq
	prevSeq := s.Stats().Seq
	if ok := s.Update(ids[4], func(f *FlowDetail) {
		f.Status = 200
		f.State = "done"
	}); !ok {
		t.Fatalf("Update failed")
	}
	got, ok := s.Get(ids[4])
	if !ok || got.Status != 200 || got.Seq <= prevSeq {
		t.Fatalf("unexpected updated flow: %+v", got)
	}
}

func TestStoreLongPollWakeupAndClear(t *testing.T) {
	s := New(10)

	// Start long-poll expecting wakeup on Create
	doneCh := make(chan ListResult, 1)
	go func() {
		res := s.ListSince(context.Background(), 0, 10, 5*time.Second)
		doneCh <- res
	}()

	time.Sleep(30 * time.Millisecond)
	id := s.Create(&FlowDetail{
		FlowSummary: FlowSummary{
			Method: "POST",
			Host:   "api.example.com",
			Path:   "/v1/items",
		},
	})

	select {
	case res := <-doneCh:
		if len(res.Flows) != 1 || res.Flows[0].ID != id {
			t.Fatalf("unexpected long-poll result: %+v", res)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("long-poll did not wake up on Create")
	}

	// Long-poll should also wake up on Clear with incremented ResetEpoch
	lastSeq := s.Stats().Seq
	clearCh := make(chan ListResult, 1)
	go func() {
		res := s.ListSince(context.Background(), lastSeq, 10, 5*time.Second)
		clearCh <- res
	}()

	time.Sleep(30 * time.Millisecond)
	epoch := s.Clear()
	if epoch != 1 {
		t.Fatalf("Clear epoch = %d, want 1", epoch)
	}

	select {
	case res := <-clearCh:
		if res.ResetEpoch != 1 || res.Buffered != 0 {
			t.Fatalf("unexpected result after Clear: %+v", res)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("long-poll did not wake up on Clear")
	}
}
