package proxy

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"f50-capture/internal/ca"
	"f50-capture/internal/store"
)

const (
	DefaultTransparentPort = 18443
	DefaultExplicitPort    = 18888
	DefaultMaxBodyBytes    = 1 << 20 // 1 MiB
)

// ErrFlowNotFound is returned when a requested flow ID is not in the store.
var ErrFlowNotFound = errors.New("flow not found")

// Config controls how the proxy engine runs.
type Config struct {
	Mode               string `json:"mode"` // "transparent", "explicit", "both"
	TransparentPort    int    `json:"transparent_port"`
	ExplicitPort       int    `json:"explicit_port"`
	MITMHTTPS          bool   `json:"mitm_https"`
	UpstreamProxy      string `json:"upstream_proxy"`
	HostFilter         string `json:"host_filter"`
	MaxFlows           int    `json:"max_flows"`
	MaxBodyBytes       int64  `json:"max_body_bytes"`
	TransparentBind    string `json:"transparent_bind,omitempty"`
	ExplicitBind       string `json:"explicit_bind,omitempty"`
	InsecureSkipVerify bool   `json:"insecure_skip_verify,omitempty"`
}

// Status describes the current runtime state of the proxy engine.
type Status struct {
	Running         bool   `json:"running"`
	Mode            string `json:"mode"`
	TransparentAddr string `json:"transparent_addr,omitempty"`
	ExplicitAddr    string `json:"explicit_addr,omitempty"`
	MITMHTTPS       bool   `json:"mitm_https"`
	UpstreamProxy   string `json:"upstream_proxy,omitempty"`
	HostFilter      string `json:"host_filter,omitempty"`
	MaxFlows        int    `json:"max_flows"`
	MaxBodyBytes    int64  `json:"max_body_bytes"`
	BufferedFlows   int    `json:"buffered_flows"`
	TotalCaptured   uint64 `json:"total_captured"`
	Seq             uint64 `json:"seq"`
	ResetEpoch      uint64 `json:"reset_epoch"`
}

// Engine coordinates explicit and transparent proxy listeners, TLS MITM, and flow recording.
type Engine struct {
	ca    *ca.Manager
	store *store.Store

	mu          sync.RWMutex
	running     bool
	cfg         Config
	hostRules   []string
	dialer      *upstreamDialer
	explicitLn  net.Listener
	transLn     net.Listener
	explicitAdr string
	transAdr    string
	cancel      context.CancelFunc
	wg          sync.WaitGroup
}

// NewEngine creates a new proxy Engine bound to the given CA Manager and Flow Store.
func NewEngine(caMgr *ca.Manager, flowStore *store.Store) *Engine {
	d, _ := newUpstreamDialer("")
	return &Engine{
		ca:     caMgr,
		store:  flowStore,
		dialer: d,
		cfg: Config{
			Mode:            "both",
			TransparentPort: DefaultTransparentPort,
			ExplicitPort:    DefaultExplicitPort,
			MITMHTTPS:       true,
			MaxFlows:        store.DefaultMaxFlows,
			MaxBodyBytes:    DefaultMaxBodyBytes,
		},
	}
}

// Start applies cfg and starts the configured proxy listener(s).
// If already running, it stops the existing listeners first and restarts with the new config.
func (e *Engine) Start(cfg Config) (Status, error) {
	cfg = normalizeConfig(cfg)
	if cfg.Mode != "transparent" && cfg.Mode != "explicit" && cfg.Mode != "both" {
		return Status{}, fmt.Errorf("invalid mode %q (expected transparent, explicit, or both)", cfg.Mode)
	}

	dialer, err := newUpstreamDialer(cfg.UpstreamProxy)
	if err != nil {
		return Status{}, err
	}

	// Stop any active listeners first.
	e.Stop()

	var (
		explicitLn  net.Listener
		transLn     net.Listener
		explicitAdr string
		transAdr    string
	)

	if cfg.Mode == "explicit" || cfg.Mode == "both" {
		bind := cfg.ExplicitBind
		if bind == "" {
			bind = "0.0.0.0"
		}
		addr := net.JoinHostPort(bind, strconv.Itoa(cfg.ExplicitPort))
		ln, err := net.Listen("tcp", addr)
		if err != nil {
			return Status{}, fmt.Errorf("listen explicit proxy on %s: %w", addr, err)
		}
		explicitLn = ln
		explicitAdr = ln.Addr().String()
	}

	if cfg.Mode == "transparent" || cfg.Mode == "both" {
		addr := net.JoinHostPort(cfg.TransparentBind, strconv.Itoa(cfg.TransparentPort))
		ln, err := net.Listen("tcp", addr)
		if err != nil {
			if explicitLn != nil {
				_ = explicitLn.Close()
			}
			return Status{}, fmt.Errorf("listen transparent proxy on %s: %w", addr, err)
		}
		transLn = ln
		transAdr = ln.Addr().String()
	}

	e.store.SetMaxFlows(cfg.MaxFlows)
	ctx, cancel := context.WithCancel(context.Background())

	e.mu.Lock()
	e.running = true
	e.cfg = cfg
	e.hostRules = parseHostFilter(cfg.HostFilter)
	e.dialer = dialer
	e.explicitLn = explicitLn
	e.transLn = transLn
	e.explicitAdr = explicitAdr
	e.transAdr = transAdr
	e.cancel = cancel
	e.mu.Unlock()

	if explicitLn != nil {
		e.wg.Add(1)
		go func() {
			defer e.wg.Done()
			e.acceptLoop(ctx, explicitLn, e.handleExplicitConn)
		}()
	}
	if transLn != nil {
		e.wg.Add(1)
		go func() {
			defer e.wg.Done()
			e.acceptLoop(ctx, transLn, e.handleTransparentConn)
		}()
	}

	return e.Status(), nil
}

// SetUpstream switches subsequent requests and connections without disturbing
// listeners, in-flight requests, or established tunnels.
func (e *Engine) SetUpstream(raw string) (Status, error) {
	raw = strings.TrimSpace(raw)
	dialer, err := newUpstreamDialer(raw)
	if err != nil {
		return Status{}, err
	}

	e.mu.Lock()
	e.cfg.UpstreamProxy = raw
	e.dialer = dialer
	e.mu.Unlock()
	return e.Status(), nil
}

// Stop closes active proxy listeners and waits for accept loops to exit.
func (e *Engine) Stop() Status {
	e.mu.Lock()
	if !e.running {
		e.mu.Unlock()
		return e.Status()
	}
	cancel := e.cancel
	explicitLn := e.explicitLn
	transLn := e.transLn
	e.running = false
	e.explicitLn = nil
	e.transLn = nil
	e.explicitAdr = ""
	e.transAdr = ""
	e.cancel = nil
	e.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if explicitLn != nil {
		_ = explicitLn.Close()
	}
	if transLn != nil {
		_ = transLn.Close()
	}
	e.wg.Wait()
	return e.Status()
}

// Status returns a snapshot of the engine state and store metrics.
func (e *Engine) Status() Status {
	e.mu.RLock()
	st := Status{
		Running:         e.running,
		Mode:            e.cfg.Mode,
		TransparentAddr: e.transAdr,
		ExplicitAddr:    e.explicitAdr,
		MITMHTTPS:       e.cfg.MITMHTTPS,
		UpstreamProxy:   e.cfg.UpstreamProxy,
		HostFilter:      e.cfg.HostFilter,
		MaxFlows:        e.cfg.MaxFlows,
		MaxBodyBytes:    e.cfg.MaxBodyBytes,
	}
	e.mu.RUnlock()

	stats := e.store.Stats()
	st.BufferedFlows = stats.Buffered
	st.TotalCaptured = stats.TotalCaptured
	st.Seq = stats.Seq
	st.ResetEpoch = stats.ResetEpoch
	return st
}

func (e *Engine) acceptLoop(ctx context.Context, ln net.Listener, handler func(context.Context, net.Conn)) {
	for {
		conn, err := ln.Accept()
		if err != nil {
			if ctx.Err() != nil || errors.Is(err, net.ErrClosed) {
				return
			}
			time.Sleep(50 * time.Millisecond)
			continue
		}
		go handler(ctx, conn)
	}
}

func (e *Engine) snapshotRuntime() (Config, []string, *upstreamDialer) {
	e.mu.RLock()
	defer e.mu.RUnlock()
	return e.cfg, e.hostRules, e.dialer
}

func normalizeConfig(cfg Config) Config {
	cfg.Mode = strings.ToLower(strings.TrimSpace(cfg.Mode))
	cfg.UpstreamProxy = strings.TrimSpace(cfg.UpstreamProxy)
	if cfg.Mode == "" {
		cfg.Mode = "both"
	}
	if cfg.TransparentPort < 0 {
		cfg.TransparentPort = DefaultTransparentPort
	}
	if cfg.ExplicitPort < 0 {
		cfg.ExplicitPort = DefaultExplicitPort
	}
	if cfg.MaxFlows <= 0 {
		cfg.MaxFlows = store.DefaultMaxFlows
	}
	if cfg.MaxBodyBytes <= 0 {
		cfg.MaxBodyBytes = DefaultMaxBodyBytes
	}
	return cfg
}

func parseHostFilter(filter string) []string {
	if strings.TrimSpace(filter) == "" {
		return nil
	}
	parts := strings.Split(filter, ",")
	rules := make([]string, 0, len(parts))
	for _, p := range parts {
		p = strings.ToLower(strings.TrimSpace(p))
		p = strings.TrimPrefix(p, "*.")
		p = strings.TrimPrefix(p, ".")
		p = strings.TrimSuffix(p, ".")
		if p != "" {
			rules = append(rules, p)
		}
	}
	return rules
}

func matchesHostFilter(host string, rules []string) bool {
	if len(rules) == 0 {
		return true
	}
	h := stripPort(host)
	h = strings.ToLower(strings.TrimSuffix(h, "."))
	for _, rule := range rules {
		if h == rule || strings.HasSuffix(h, "."+rule) {
			return true
		}
	}
	return false
}

func stripPort(hostport string) string {
	h := strings.TrimSpace(hostport)
	if host, _, err := net.SplitHostPort(h); err == nil {
		h = host
	}
	h = strings.TrimPrefix(h, "[")
	h = strings.TrimSuffix(h, "]")
	return h
}

func splitHostPortDefault(hostport string, defaultPort int) (string, int) {
	h := strings.TrimSpace(hostport)
	if host, portStr, err := net.SplitHostPort(h); err == nil {
		if p, err2 := strconv.Atoi(portStr); err2 == nil && p > 0 {
			return strings.Trim(host, "[]"), p
		}
		return strings.Trim(host, "[]"), defaultPort
	}
	return strings.Trim(h, "[]"), defaultPort
}

func clientIPFromConn(conn net.Conn) string {
	if conn == nil || conn.RemoteAddr() == nil {
		return ""
	}
	host, _, err := net.SplitHostPort(conn.RemoteAddr().String())
	if err != nil {
		return conn.RemoteAddr().String()
	}
	return host
}

// captureReader wraps an io.ReadCloser, capturing up to limit bytes while passing all bytes through.
type captureReader struct {
	rc        io.ReadCloser
	limit     int64
	buf       bytes.Buffer
	total     int64
	truncated bool
}

func newCaptureReader(rc io.ReadCloser, limit int64) *captureReader {
	if rc == nil {
		rc = http.NoBody
	}
	return &captureReader{
		rc:    rc,
		limit: limit,
	}
}

func (r *captureReader) Read(p []byte) (int, error) {
	n, err := r.rc.Read(p)
	if n > 0 {
		r.total += int64(n)
		rem := r.limit - int64(r.buf.Len())
		if rem > 0 {
			toWrite := int64(n)
			if toWrite > rem {
				toWrite = rem
				r.truncated = true
			}
			_, _ = r.buf.Write(p[:toWrite])
		} else {
			r.truncated = true
		}
	}
	return n, err
}

func (r *captureReader) Close() error {
	return r.rc.Close()
}

func headersToPairs(h http.Header) [][2]string {
	pairs := make([][2]string, 0, len(h))
	for k, vals := range h {
		for _, v := range vals {
			pairs = append(pairs, [2]string{k, v})
		}
	}
	return pairs
}

func decodeBodyIfGzip(raw []byte, contentEncoding string, maxBytes int64) ([]byte, bool) {
	if len(raw) == 0 {
		return raw, false
	}
	if !strings.EqualFold(strings.TrimSpace(contentEncoding), "gzip") {
		return raw, false
	}
	gr, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		return raw, false
	}
	defer gr.Close()

	decoded, err := io.ReadAll(io.LimitReader(gr, maxBytes+1))
	if err != nil {
		return raw, false
	}
	if int64(len(decoded)) > maxBytes {
		decoded = decoded[:maxBytes]
	}
	return decoded, true
}

func cloneCleanHeaders(src http.Header) http.Header {
	dst := src.Clone()
	dst.Del("Proxy-Connection")
	dst.Del("Proxy-Authenticate")
	dst.Del("Proxy-Authorization")
	return dst
}

// serveHTTPStream handles one or more HTTP/1.1 requests over clientConn (either plain HTTP or decrypted MITM TLS).
func (e *Engine) serveHTTPStream(
	ctx context.Context,
	clientConn net.Conn,
	br *bufio.Reader,
	scheme string,
	directAddr string,
	defaultHost string,
	defaultPort int,
	tlsSNI string,
	tlsALPN string,
) {
	clientIP := clientIPFromConn(clientConn)

	for {
		req, err := http.ReadRequest(br)
		if err != nil {
			return
		}

		// Keep-alive requests can straddle an upstream change.
		cfg, rules, dialer := e.snapshotRuntime()
		hostHeader := req.Host
		if hostHeader == "" && req.URL != nil {
			hostHeader = req.URL.Host
		}
		if hostHeader == "" {
			hostHeader = defaultHost
		}
		host, port := splitHostPortDefault(hostHeader, defaultPort)
		targetDialAddr := directAddr
		if cfg.UpstreamProxy != "" {
			// Send the domain to the proxy. HTTPS stays pinned to the CONNECT
			// target or original TLS SNI, even if the HTTP Host differs.
			if scheme == "https" {
				targetDialAddr = net.JoinHostPort(defaultHost, strconv.Itoa(defaultPort))
			} else {
				targetDialAddr = net.JoinHostPort(host, strconv.Itoa(port))
			}
		}
		sni := tlsSNI
		if sni == "" && scheme == "https" {
			sni = host
		}

		record := matchesHostFilter(host, rules)
		closeAfter := e.forwardHTTPRequest(
			ctx,
			clientConn,
			req,
			clientIP,
			scheme,
			host,
			port,
			targetDialAddr,
			sni,
			tlsALPN,
			cfg,
			dialer,
			record,
		)
		if closeAfter || req.Close {
			return
		}
	}
}

// forwardHTTPRequest sends a single HTTP request upstream, streams the response to clientConn,
// and optionally records the flow in the store. Returns true if the client connection should be closed.
func (e *Engine) forwardHTTPRequest(
	ctx context.Context,
	clientConn net.Conn,
	req *http.Request,
	clientIP string,
	scheme string,
	host string,
	port int,
	targetDialAddr string,
	tlsSNI string,
	tlsALPN string,
	cfg Config,
	dialer *upstreamDialer,
	record bool,
) bool {
	startTime := time.Now()

	path := req.URL.RequestURI()
	if path == "" {
		path = "/"
	}
	fullURL := buildFullURL(scheme, host, port, path)

	var flowID uint64
	if record {
		flowID = e.store.Create(&store.FlowDetail{
			FlowSummary: store.FlowSummary{
				StartedAt: startTime.UnixMilli(),
				ClientIP:  clientIP,
				Scheme:    scheme,
				Method:    req.Method,
				Host:      host,
				Port:      port,
				Path:      path,
				URL:       fullURL,
				Protocol:  req.Proto,
				State:     "pending",
			},
			ReqHeaders: headersToPairs(req.Header),
			ResHeaders: [][2]string{},
			TLSSNI:     tlsSNI,
			TLSALPN:    tlsALPN,
		})
	}

	reqCap := newCaptureReader(req.Body, cfg.MaxBodyBytes)
	outReq := req.Clone(ctx)
	outReq.RequestURI = ""
	outReq.URL.Scheme = scheme
	outReq.URL.Host = net.JoinHostPort(host, strconv.Itoa(port))
	if (scheme == "http" && port == 80) || (scheme == "https" && port == 443) {
		outReq.URL.Host = host
	}
	outReq.Host = req.Host
	if outReq.Host == "" {
		outReq.Host = outReq.URL.Host
	}
	outReq.Header = cloneCleanHeaders(req.Header)
	outReq.Body = reqCap

	transport := e.newTransport(dialer, targetDialAddr, tlsSNI, cfg.InsecureSkipVerify)
	defer transport.CloseIdleConnections()

	resp, err := transport.RoundTrip(outReq)
	if err != nil {
		if record {
			e.store.Update(flowID, func(f *store.FlowDetail) {
				f.DurationMs = time.Since(startTime).Milliseconds()
				f.ReqSize = reqCap.total
				f.ReqBodyB64 = base64.StdEncoding.EncodeToString(reqCap.buf.Bytes())
				f.ReqBodyTruncated = reqCap.truncated
				f.State = "error"
				f.Error = err.Error()
			})
		}
		_, _ = fmt.Fprintf(clientConn, "HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nupstream error: %s\n", err.Error())
		return true
	}

	resCap := newCaptureReader(resp.Body, cfg.MaxBodyBytes)
	resp.Body = resCap

	writeErr := resp.Write(clientConn)
	_ = resCap.Close()

	if record {
		rawResBody := resCap.buf.Bytes()
		decodedResBody, wasDecoded := decodeBodyIfGzip(rawResBody, resp.Header.Get("Content-Encoding"), cfg.MaxBodyBytes)
		e.store.Update(flowID, func(f *store.FlowDetail) {
			f.DurationMs = time.Since(startTime).Milliseconds()
			f.Status = resp.StatusCode
			f.ContentType = resp.Header.Get("Content-Type")
			f.ReqSize = reqCap.total
			f.ResSize = resCap.total
			f.ReqBodyB64 = base64.StdEncoding.EncodeToString(reqCap.buf.Bytes())
			f.ReqBodyTruncated = reqCap.truncated
			f.ResHeaders = headersToPairs(resp.Header)
			f.ResBodyB64 = base64.StdEncoding.EncodeToString(decodedResBody)
			f.ResBodyTruncated = resCap.truncated
			f.ResBodyDecoded = wasDecoded
			if writeErr != nil {
				f.State = "error"
				f.Error = writeErr.Error()
			} else {
				f.State = "done"
			}
		})
	}

	return writeErr != nil || resp.Close
}

func (e *Engine) newTransport(dialer *upstreamDialer, targetDialAddr, tlsSNI string, insecureSkipVerify bool) *http.Transport {
	return &http.Transport{
		DisableCompression:    true,
		ForceAttemptHTTP2:     false,
		ResponseHeaderTimeout: 30 * time.Second,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			if targetDialAddr != "" {
				addr = targetDialAddr
			}
			return dialer.DialContext(ctx, network, addr)
		},
		DialTLSContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			if targetDialAddr != "" {
				addr = targetDialAddr
			}
			rawConn, err := dialer.DialContext(ctx, network, addr)
			if err != nil {
				return nil, err
			}
			serverName := tlsSNI
			if serverName == "" {
				serverName = stripPort(addr)
			}
			tlsCfg := &tls.Config{
				ServerName:         serverName,
				InsecureSkipVerify: insecureSkipVerify,
				NextProtos:         []string{"http/1.1"},
			}
			tlsConn := tls.Client(rawConn, tlsCfg)
			if err := tlsConn.HandshakeContext(ctx); err != nil {
				_ = rawConn.Close()
				return nil, err
			}
			return tlsConn, nil
		},
	}
}

func buildFullURL(scheme, host string, port int, path string) string {
	hostPart := host
	if strings.Contains(hostPart, ":") && !strings.HasPrefix(hostPart, "[") {
		hostPart = "[" + hostPart + "]"
	}
	if (scheme == "http" && port != 80) || (scheme == "https" && port != 443) {
		hostPart = fmt.Sprintf("%s:%d", hostPart, port)
	}
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	return fmt.Sprintf("%s://%s%s", scheme, hostPart, path)
}

// tunnelBidirectional copies bytes in both directions and returns (clientToUpstream, upstreamToClient).
func tunnelBidirectional(client, upstream net.Conn) (int64, int64) {
	var (
		c2u int64
		u2c int64
		wg  sync.WaitGroup
	)
	wg.Add(2)
	go func() {
		defer wg.Done()
		c2u, _ = io.Copy(upstream, client)
		if tc, ok := upstream.(*net.TCPConn); ok {
			_ = tc.CloseWrite()
		}
	}()
	go func() {
		defer wg.Done()
		u2c, _ = io.Copy(client, upstream)
		if tc, ok := client.(*net.TCPConn); ok {
			_ = tc.CloseWrite()
		}
	}()
	wg.Wait()
	return c2u, u2c
}
