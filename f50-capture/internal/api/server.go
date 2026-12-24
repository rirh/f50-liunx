package api

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"f50-capture/internal/ca"
	"f50-capture/internal/proxy"
	"f50-capture/internal/store"
)

type envelope struct {
	OK    bool   `json:"ok"`
	Data  any    `json:"data,omitempty"`
	Error string `json:"error,omitempty"`
}

type healthData struct {
	Version       string `json:"version"`
	CAFingerprint string `json:"ca_fingerprint"`
	proxy.Status
}

// Server serves the loopback authenticated JSON control API.
type Server struct {
	version string
	token   string
	ca      *ca.Manager
	store   *store.Store
	engine  *proxy.Engine
	httpSrv *http.Server
}

// NewServer constructs a control API Server.
func NewServer(version, token string, caMgr *ca.Manager, flowStore *store.Store, engine *proxy.Engine) *Server {
	s := &Server{
		version: version,
		token:   token,
		ca:      caMgr,
		store:   flowStore,
		engine:  engine,
	}
	s.httpSrv = &http.Server{
		Handler:           s.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}
	s.httpSrv.SetKeepAlivesEnabled(false)
	return s
}

// Handler returns the HTTP handler (useful for tests).
func (s *Server) Handler() http.Handler {
	return http.HandlerFunc(s.serveHTTP)
}

// ListenAndServe binds addr and serves control requests until Shutdown is called.
func (s *Server) ListenAndServe(addr string) error {
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	return s.httpSrv.Serve(ln)
}

// Shutdown gracefully stops the control API server.
func (s *Server) Shutdown(ctx context.Context) error {
	return s.httpSrv.Shutdown(ctx)
}

func (s *Server) serveHTTP(w http.ResponseWriter, r *http.Request) {
	if !s.authorized(r) {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}

	path := r.URL.Path
	switch {
	case path == "/v1/health" || path == "/v1/status":
		if r.Method != http.MethodGet {
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		writeOK(w, healthData{
			Version:       s.version,
			CAFingerprint: s.ca.Info().FingerprintSHA256,
			Status:        s.engine.Status(),
		})

	case path == "/v1/start":
		if r.Method != http.MethodPost {
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		s.handleStart(w, r)

	case path == "/v1/upstream":
		if r.Method != http.MethodPost {
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		s.handleUpstream(w, r)

	case path == "/v1/stop":
		if r.Method != http.MethodPost {
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		writeOK(w, s.engine.Stop())

	case path == "/v1/ca":
		if r.Method != http.MethodGet {
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		writeOK(w, s.ca.Info())

	case path == "/v1/ca/regenerate":
		if r.Method != http.MethodPost {
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		info, err := s.ca.Regenerate()
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeOK(w, info)

	case path == "/v1/flows":
		if r.Method != http.MethodGet {
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		s.handleListFlows(w, r)

	case path == "/v1/flows/clear":
		if r.Method != http.MethodPost {
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		epoch := s.store.Clear()
		writeOK(w, map[string]uint64{"reset_epoch": epoch})

	case strings.HasPrefix(path, "/v1/flows/"):
		s.handleFlowByID(w, r, strings.TrimPrefix(path, "/v1/flows/"))

	default:
		writeError(w, http.StatusNotFound, "not found")
	}
}

func (s *Server) handleStart(w http.ResponseWriter, r *http.Request) {
	cfg := proxy.Config{
		Mode:            "both",
		TransparentPort: proxy.DefaultTransparentPort,
		ExplicitPort:    proxy.DefaultExplicitPort,
		MITMHTTPS:       true,
		MaxFlows:        store.DefaultMaxFlows,
		MaxBodyBytes:    proxy.DefaultMaxBodyBytes,
	}

	if r.Body != nil {
		body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
		if err != nil {
			writeError(w, http.StatusBadRequest, "failed to read request body")
			return
		}
		if len(strings.TrimSpace(string(body))) > 0 {
			if err := json.Unmarshal(body, &cfg); err != nil {
				writeError(w, http.StatusBadRequest, "invalid json: "+err.Error())
				return
			}
		}
	}

	st, err := s.engine.Start(cfg)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, st)
}

func (s *Server) handleUpstream(w http.ResponseWriter, r *http.Request) {
	// Only an explicit empty string clears the current upstream.
	var patch struct {
		UpstreamProxy *string `json:"upstream_proxy"`
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
	if err != nil || json.Unmarshal(body, &patch) != nil || patch.UpstreamProxy == nil {
		writeError(w, http.StatusBadRequest, "upstream_proxy must be a string")
		return
	}
	st, err := s.engine.SetUpstream(*patch.UpstreamProxy)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, st)
}

func (s *Server) handleListFlows(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()

	var (
		since  uint64
		limit  int
		waitMs int
		err    error
	)
	if v := q.Get("since"); v != "" {
		since, err = strconv.ParseUint(v, 10, 64)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid since parameter")
			return
		}
	}
	if v := q.Get("limit"); v != "" {
		limit, err = strconv.Atoi(v)
		if err != nil || limit < 0 {
			writeError(w, http.StatusBadRequest, "invalid limit parameter")
			return
		}
	}
	if v := q.Get("wait_ms"); v != "" {
		waitMs, err = strconv.Atoi(v)
		if err != nil || waitMs < 0 {
			writeError(w, http.StatusBadRequest, "invalid wait_ms parameter")
			return
		}
	}

	res := s.store.ListSince(r.Context(), since, limit, time.Duration(waitMs)*time.Millisecond)
	writeOK(w, res)
}

func (s *Server) handleFlowByID(w http.ResponseWriter, r *http.Request, rest string) {
	if strings.HasSuffix(rest, "/replay") {
		if r.Method != http.MethodPost {
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		idStr := strings.TrimSuffix(rest, "/replay")
		id, err := strconv.ParseUint(idStr, 10, 64)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid flow id")
			return
		}
		detail, err := s.engine.Replay(r.Context(), id)
		if err != nil {
			if errors.Is(err, proxy.ErrFlowNotFound) {
				writeError(w, http.StatusNotFound, "flow not found")
				return
			}
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeOK(w, detail)
		return
	}

	if strings.Contains(rest, "/") {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	id, err := strconv.ParseUint(rest, 10, 64)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid flow id")
		return
	}
	detail, ok := s.store.Get(id)
	if !ok {
		writeError(w, http.StatusNotFound, "flow not found")
		return
	}
	writeOK(w, detail)
}

func (s *Server) authorized(r *http.Request) bool {
	if s.token == "" {
		return false
	}
	expected := "Bearer " + s.token
	got := r.Header.Get("Authorization")
	if len(got) != len(expected) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(got), []byte(expected)) == 1
}

func writeOK(w http.ResponseWriter, data any) {
	writeJSON(w, http.StatusOK, envelope{OK: true, Data: data})
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, envelope{OK: false, Error: msg})
}

func writeJSON(w http.ResponseWriter, status int, payload envelope) {
	b, err := json.Marshal(payload)
	if err != nil {
		b = []byte(`{"ok":false,"error":"internal marshal error"}`)
		status = http.StatusInternalServerError
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Content-Length", strconv.Itoa(len(b)))
	w.Header().Set("Connection", "close")
	w.WriteHeader(status)
	_, _ = w.Write(b)
}
