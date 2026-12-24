package store

import (
	"context"
	"sort"
	"sync"
	"time"
)

const (
	DefaultMaxFlows = 1000
	MaxWaitDuration = 15 * time.Second
)

// FlowSummary holds the lightweight metadata returned in flow listings.
type FlowSummary struct {
	ID          uint64 `json:"id"`
	Seq         uint64 `json:"seq"`
	StartedAt   int64  `json:"started_at"`
	DurationMs  int64  `json:"duration_ms"`
	ClientIP    string `json:"client_ip"`
	Scheme      string `json:"scheme"`
	Method      string `json:"method"`
	Host        string `json:"host"`
	Port        int    `json:"port"`
	Path        string `json:"path"`
	URL         string `json:"url"`
	Protocol    string `json:"protocol"`
	Status      int    `json:"status"`
	ContentType string `json:"content_type"`
	ReqSize     int64  `json:"req_size"`
	ResSize     int64  `json:"res_size"`
	State       string `json:"state"`
	Error       string `json:"error"`
}

// FlowDetail extends FlowSummary with captured headers, bodies, and TLS info.
type FlowDetail struct {
	FlowSummary
	ReqHeaders       [][2]string `json:"req_headers"`
	ResHeaders       [][2]string `json:"res_headers"`
	ReqBodyB64       string      `json:"req_body_b64"`
	ReqBodyTruncated bool        `json:"req_body_truncated"`
	ResBodyB64       string      `json:"res_body_b64"`
	ResBodyTruncated bool        `json:"res_body_truncated"`
	ResBodyDecoded   bool        `json:"res_body_decoded"`
	TLSSNI           string      `json:"tls_sni"`
	TLSALPN          string      `json:"tls_alpn"`
}

// ListResult is returned by ListSince for incremental and long-poll queries.
type ListResult struct {
	Flows         []FlowSummary `json:"flows"`
	Seq           uint64        `json:"seq"`
	ResetEpoch    uint64        `json:"reset_epoch"`
	TotalCaptured uint64        `json:"total_captured"`
	Buffered      int           `json:"buffered"`
}

// Stats reports current store counters.
type Stats struct {
	MaxFlows      int
	Buffered      int
	TotalCaptured uint64
	Seq           uint64
	ResetEpoch    uint64
}

// Store is a thread-safe ring buffer of captured flows with long-poll notifications.
type Store struct {
	mu            sync.RWMutex
	maxFlows      int
	ring          []*FlowDetail
	byID          map[uint64]*FlowDetail
	nextID        uint64
	seq           uint64
	resetEpoch    uint64
	totalCaptured uint64
	notifyCh      chan struct{}
}

// New creates a new Store with the given ring buffer capacity.
func New(maxFlows int) *Store {
	if maxFlows <= 0 {
		maxFlows = DefaultMaxFlows
	}
	return &Store{
		maxFlows: maxFlows,
		ring:     make([]*FlowDetail, 0, min(maxFlows, 256)),
		byID:     make(map[uint64]*FlowDetail),
		notifyCh: make(chan struct{}),
	}
}

// SetMaxFlows updates the ring buffer capacity, evicting the oldest flows if needed.
func (s *Store) SetMaxFlows(maxFlows int) {
	if maxFlows <= 0 {
		maxFlows = DefaultMaxFlows
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.maxFlows = maxFlows
	if len(s.ring) > maxFlows {
		drop := len(s.ring) - maxFlows
		for i := 0; i < drop; i++ {
			delete(s.byID, s.ring[i].ID)
		}
		s.ring = append([]*FlowDetail(nil), s.ring[drop:]...)
	}
}

// Create inserts a new flow into the ring buffer, assigning a monotonic ID and Seq.
func (s *Store) Create(flow *FlowDetail) uint64 {
	s.mu.Lock()
	defer s.mu.Unlock()

	s.nextID++
	s.seq++
	s.totalCaptured++

	cp := cloneFlow(flow)
	cp.ID = s.nextID
	cp.Seq = s.seq
	if cp.StartedAt == 0 {
		cp.StartedAt = time.Now().UnixMilli()
	}
	if cp.State == "" {
		cp.State = "pending"
	}

	if len(s.ring) >= s.maxFlows {
		evicted := s.ring[0]
		delete(s.byID, evicted.ID)
		copy(s.ring, s.ring[1:])
		s.ring[len(s.ring)-1] = cp
	} else {
		s.ring = append(s.ring, cp)
	}
	s.byID[cp.ID] = cp

	s.broadcastLocked()
	return cp.ID
}

// Update mutates an existing flow (if still present in the ring buffer), bumps Seq, and notifies waiters.
func (s *Store) Update(id uint64, fn func(*FlowDetail)) bool {
	s.mu.Lock()
	defer s.mu.Unlock()

	f, ok := s.byID[id]
	if !ok {
		return false
	}
	fn(f)
	if f.ReqHeaders == nil {
		f.ReqHeaders = [][2]string{}
	}
	if f.ResHeaders == nil {
		f.ResHeaders = [][2]string{}
	}
	s.seq++
	f.Seq = s.seq
	s.broadcastLocked()
	return true
}

// Get returns a deep copy of a single flow by ID.
func (s *Store) Get(id uint64) (*FlowDetail, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	f, ok := s.byID[id]
	if !ok {
		return nil, false
	}
	return cloneFlow(f), true
}

// Clear removes all buffered flows, increments ResetEpoch, and wakes any long-poll waiters.
func (s *Store) Clear() uint64 {
	s.mu.Lock()
	defer s.mu.Unlock()

	s.ring = s.ring[:0]
	s.byID = make(map[uint64]*FlowDetail)
	s.resetEpoch++
	s.broadcastLocked()
	return s.resetEpoch
}

// Stats returns a snapshot of store counters.
func (s *Store) Stats() Stats {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return Stats{
		MaxFlows:      s.maxFlows,
		Buffered:      len(s.ring),
		TotalCaptured: s.totalCaptured,
		Seq:           s.seq,
		ResetEpoch:    s.resetEpoch,
	}
}

// ListSince returns flows with Seq > since, waiting up to wait (capped at 15s) if none are available yet.
func (s *Store) ListSince(ctx context.Context, since uint64, limit int, wait time.Duration) ListResult {
	if wait < 0 {
		wait = 0
	}
	if wait > MaxWaitDuration {
		wait = MaxWaitDuration
	}

	var deadline time.Time
	if wait > 0 {
		deadline = time.Now().Add(wait)
	}

	s.mu.RLock()
	initialEpoch := s.resetEpoch
	res, ch := s.collectSinceLocked(since, limit)
	s.mu.RUnlock()

	if len(res.Flows) > 0 || wait == 0 {
		return res
	}

	for {
		remaining := time.Until(deadline)
		if remaining <= 0 {
			s.mu.RLock()
			res, _ = s.collectSinceLocked(since, limit)
			s.mu.RUnlock()
			return res
		}

		timer := time.NewTimer(remaining)
		select {
		case <-ch:
			timer.Stop()
		case <-timer.C:
			s.mu.RLock()
			res, _ = s.collectSinceLocked(since, limit)
			s.mu.RUnlock()
			return res
		case <-ctx.Done():
			timer.Stop()
			s.mu.RLock()
			res, _ = s.collectSinceLocked(since, limit)
			s.mu.RUnlock()
			return res
		}

		s.mu.RLock()
		res, ch = s.collectSinceLocked(since, limit)
		epochChanged := s.resetEpoch != initialEpoch
		s.mu.RUnlock()

		if len(res.Flows) > 0 || epochChanged {
			return res
		}
	}
}

func (s *Store) collectSinceLocked(since uint64, limit int) (ListResult, chan struct{}) {
	matches := make([]FlowSummary, 0)
	for _, f := range s.ring {
		if f.Seq > since {
			matches = append(matches, f.FlowSummary)
		}
	}
	sort.Slice(matches, func(i, j int) bool {
		return matches[i].Seq < matches[j].Seq
	})
	if limit > 0 && len(matches) > limit {
		matches = matches[:limit]
	}

	return ListResult{
		Flows:         matches,
		Seq:           s.seq,
		ResetEpoch:    s.resetEpoch,
		TotalCaptured: s.totalCaptured,
		Buffered:      len(s.ring),
	}, s.notifyCh
}

func (s *Store) broadcastLocked() {
	close(s.notifyCh)
	s.notifyCh = make(chan struct{})
}

func cloneFlow(src *FlowDetail) *FlowDetail {
	if src == nil {
		return &FlowDetail{
			ReqHeaders: [][2]string{},
			ResHeaders: [][2]string{},
		}
	}
	cp := *src
	if src.ReqHeaders != nil {
		cp.ReqHeaders = make([][2]string, len(src.ReqHeaders))
		copy(cp.ReqHeaders, src.ReqHeaders)
	} else {
		cp.ReqHeaders = [][2]string{}
	}
	if src.ResHeaders != nil {
		cp.ResHeaders = make([][2]string, len(src.ResHeaders))
		copy(cp.ResHeaders, src.ResHeaders)
	} else {
		cp.ResHeaders = [][2]string{}
	}
	return &cp
}
