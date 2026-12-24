package proxy

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"f50-capture/internal/ca"
	"f50-capture/internal/store"
)

func TestMatchesHostFilter(t *testing.T) {
	rules := parseHostFilter("example.com, *.api.foo.bar")
	cases := []struct {
		host string
		want bool
	}{
		{"example.com", true},
		{"sub.example.com:443", true},
		{"notexample.com", false},
		{"api.foo.bar", true},
		{"v2.api.foo.bar", true},
		{"other.org", false},
	}
	for _, tc := range cases {
		if got := matchesHostFilter(tc.host, rules); got != tc.want {
			t.Errorf("matchesHostFilter(%q) = %v, want %v", tc.host, got, tc.want)
		}
	}
	if !matchesHostFilter("anything.test", nil) {
		t.Errorf("empty filter should match all hosts")
	}
}

func TestPeekClientHelloSNI(t *testing.T) {
	c1, c2 := net.Pipe()
	defer c1.Close()
	defer c2.Close()

	go func() {
		tlsClient := tls.Client(c1, &tls.Config{
			ServerName:         "sni.example.test",
			InsecureSkipVerify: true,
		})
		_ = tlsClient.Handshake()
		_ = tlsClient.Close()
	}()

	br := bufio.NewReaderSize(c2, 16384)
	sni, err := peekClientHelloSNI(br)
	if err != nil {
		t.Fatalf("peekClientHelloSNI: %v", err)
	}
	if sni != "sni.example.test" {
		t.Fatalf("sni = %q, want %q", sni, "sni.example.test")
	}
}

func TestExplicitHTTPAndGzipAndReplay(t *testing.T) {
	var hitCount int
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hitCount++
		reqBody, _ := io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Content-Encoding", "gzip")
		w.Header().Set("X-Echo-Header", r.Header.Get("X-Custom-Req"))
		w.WriteHeader(http.StatusCreated)

		gz := gzip.NewWriter(w)
		_, _ = gz.Write([]byte(`{"echo":"` + string(reqBody) + `"}`))
		_ = gz.Close()
	}))
	defer upstream.Close()

	caMgr, err := ca.NewManager(t.TempDir())
	if err != nil {
		t.Fatalf("ca.NewManager: %v", err)
	}
	st := store.New(100)
	eng := NewEngine(caMgr, st)
	status, err := eng.Start(Config{
		Mode:         "explicit",
		ExplicitBind: "127.0.0.1",
		ExplicitPort: 0,
		MITMHTTPS:    true,
		MaxBodyBytes: 1 << 20,
	})
	if err != nil {
		t.Fatalf("eng.Start: %v", err)
	}
	defer eng.Stop()

	proxyURL, _ := url.Parse("http://" + status.ExplicitAddr)
	client := &http.Client{
		Transport: &http.Transport{
			Proxy: http.ProxyURL(proxyURL),
		},
		Timeout: 5 * time.Second,
	}

	req, err := http.NewRequest(http.MethodPost, upstream.URL+"/submit?a=1", strings.NewReader("hello-http"))
	if err != nil {
		t.Fatalf("NewRequest: %v", err)
	}
	req.Header.Set("X-Custom-Req", "val-123")

	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("client.Do: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()

	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("status = %d, want 201", resp.StatusCode)
	}
	if string(body) != `{"echo":"hello-http"}` {
		t.Fatalf("response body = %q", string(body))
	}

	list := st.ListSince(context.Background(), 0, 10, 0)
	if len(list.Flows) != 1 {
		t.Fatalf("captured flows = %d, want 1", len(list.Flows))
	}
	detail, ok := st.Get(list.Flows[0].ID)
	if !ok {
		t.Fatalf("Get flow failed")
	}
	if detail.Scheme != "http" || detail.Method != "POST" || detail.Status != 201 || detail.State != "done" {
		t.Fatalf("unexpected flow summary: %+v", detail.FlowSummary)
	}
	reqDecoded, _ := base64.StdEncoding.DecodeString(detail.ReqBodyB64)
	if string(reqDecoded) != "hello-http" {
		t.Fatalf("captured req body = %q, want hello-http", string(reqDecoded))
	}
	resDecoded, _ := base64.StdEncoding.DecodeString(detail.ResBodyB64)
	if !detail.ResBodyDecoded || string(resDecoded) != `{"echo":"hello-http"}` {
		t.Fatalf("captured res body decoded=%v body=%q", detail.ResBodyDecoded, string(resDecoded))
	}

	// Replay captured flow
	replayed, err := eng.Replay(context.Background(), detail.ID)
	if err != nil {
		t.Fatalf("Replay: %v", err)
	}
	if replayed.ID == detail.ID || replayed.Status != 201 || replayed.ClientIP != "replay" {
		t.Fatalf("unexpected replayed flow: %+v", replayed.FlowSummary)
	}
	if hitCount != 2 {
		t.Fatalf("upstream hitCount = %d, want 2", hitCount)
	}
}

func TestExplicitHTTPSMITMAndTruncation(t *testing.T) {
	largePayload := bytes.Repeat([]byte("A"), 4096)
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		if r.URL.Path == "/large" {
			_, _ = w.Write(largePayload)
			return
		}
		_, _ = w.Write([]byte("secure-ok:" + r.Header.Get("X-Test")))
	}))
	defer upstream.Close()

	caMgr, err := ca.NewManager(t.TempDir())
	if err != nil {
		t.Fatalf("ca.NewManager: %v", err)
	}
	st := store.New(100)
	eng := NewEngine(caMgr, st)
	status, err := eng.Start(Config{
		Mode:               "explicit",
		ExplicitBind:       "127.0.0.1",
		ExplicitPort:       0,
		MITMHTTPS:          true,
		MaxBodyBytes:       512,
		InsecureSkipVerify: true, // upstream httptest TLS cert is self-signed
	})
	if err != nil {
		t.Fatalf("eng.Start: %v", err)
	}
	defer eng.Stop()

	// Client trusts ONLY our F50 Capture Root CA!
	rootPool := x509.NewCertPool()
	if !rootPool.AppendCertsFromPEM([]byte(caMgr.Info().CertPEM)) {
		t.Fatalf("AppendCertsFromPEM failed")
	}

	proxyURL, _ := url.Parse("http://" + status.ExplicitAddr)
	client := &http.Client{
		Transport: &http.Transport{
			Proxy: http.ProxyURL(proxyURL),
			TLSClientConfig: &tls.Config{
				RootCAs: rootPool,
			},
		},
		Timeout: 5 * time.Second,
	}

	// 1. Standard HTTPS MITM request
	req, _ := http.NewRequest(http.MethodGet, upstream.URL+"/secret", nil)
	req.Header.Set("X-Test", "mitm-works")
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("HTTPS MITM request failed: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if string(body) != "secure-ok:mitm-works" {
		t.Fatalf("body = %q, want secure-ok:mitm-works", string(body))
	}

	// 2. Large body streams completely to client while store truncates at 512 bytes
	resp2, err := client.Get(upstream.URL + "/large")
	if err != nil {
		t.Fatalf("HTTPS large request failed: %v", err)
	}
	body2, _ := io.ReadAll(resp2.Body)
	resp2.Body.Close()
	if !bytes.Equal(body2, largePayload) {
		t.Fatalf("client received %d bytes, want %d bytes", len(body2), len(largePayload))
	}

	list := st.ListSince(context.Background(), 0, 10, 0)
	if len(list.Flows) != 2 {
		t.Fatalf("captured flows = %d, want 2", len(list.Flows))
	}

	f1, _ := st.Get(list.Flows[0].ID)
	if f1.Scheme != "https" || f1.Path != "/secret" || f1.Status != 200 {
		t.Fatalf("unexpected f1: %+v", f1.FlowSummary)
	}
	res1, _ := base64.StdEncoding.DecodeString(f1.ResBodyB64)
	if string(res1) != "secure-ok:mitm-works" {
		t.Fatalf("f1 res body = %q", string(res1))
	}

	f2, _ := st.Get(list.Flows[1].ID)
	if !f2.ResBodyTruncated {
		t.Fatalf("expected f2.ResBodyTruncated = true")
	}
	if f2.ResSize != int64(len(largePayload)) {
		t.Fatalf("f2.ResSize = %d, want %d", f2.ResSize, len(largePayload))
	}
	res2, _ := base64.StdEncoding.DecodeString(f2.ResBodyB64)
	if len(res2) != 512 {
		t.Fatalf("captured truncated body len = %d, want 512", len(res2))
	}
}
