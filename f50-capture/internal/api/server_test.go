package api

import (
	"bytes"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"f50-capture/internal/ca"
	"f50-capture/internal/proxy"
	"f50-capture/internal/store"
)

func TestControlAPIAuthHeadersAndEndpoints(t *testing.T) {
	caMgr, err := ca.NewManager(t.TempDir())
	if err != nil {
		t.Fatalf("ca.NewManager: %v", err)
	}
	st := store.New(100)
	eng := proxy.NewEngine(caMgr, st)
	defer eng.Stop()

	srv := NewServer("1.2.3-test", "secret-token", caMgr, st, eng)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	doReq := func(method, path, token string, body any) (*http.Response, map[string]any) {
		t.Helper()
		var rBody bytes.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rBody = *bytes.NewReader(b)
		}
		req, err := http.NewRequest(method, ts.URL+path, &rBody)
		if err != nil {
			t.Fatalf("NewRequest: %v", err)
		}
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("Do %s %s: %v", method, path, err)
		}
		defer resp.Body.Close()

		// Verify required HTTP/1.1 headers for f50d client compatibility
		if ct := resp.Header.Get("Content-Type"); ct != "application/json" {
			t.Errorf("%s %s Content-Type = %q, want application/json", method, path, ct)
		}
		if cl := resp.Header.Get("Content-Length"); cl == "" {
			t.Errorf("%s %s missing explicit Content-Length", method, path)
		} else if n, err := strconv.Atoi(cl); err != nil || n <= 0 {
			t.Errorf("%s %s invalid Content-Length %q", method, path, cl)
		}
		if !resp.Close {
			t.Errorf("%s %s resp.Close = false, want true (Connection: close)", method, path)
		}

		var out map[string]any
		if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
			t.Fatalf("decode JSON %s %s: %v", method, path, err)
		}
		return resp, out
	}

	// 1. Unauthorized requests
	resp, env := doReq(http.MethodGet, "/v1/health", "", nil)
	if resp.StatusCode != http.StatusUnauthorized || env["ok"] != false {
		t.Fatalf("missing token: status=%d env=%v", resp.StatusCode, env)
	}
	resp, env = doReq(http.MethodGet, "/v1/health", "wrong-token", nil)
	if resp.StatusCode != http.StatusUnauthorized || env["ok"] != false {
		t.Fatalf("wrong token: status=%d env=%v", resp.StatusCode, env)
	}

	// 2. GET /v1/health
	resp, env = doReq(http.MethodGet, "/v1/health", "secret-token", nil)
	if resp.StatusCode != http.StatusOK || env["ok"] != true {
		t.Fatalf("health: status=%d env=%v", resp.StatusCode, env)
	}
	data := env["data"].(map[string]any)
	if data["version"] != "1.2.3-test" || data["running"] != false {
		t.Fatalf("unexpected health data: %v", data)
	}

	// 3. GET /v1/ca & POST /v1/ca/regenerate
	resp, env = doReq(http.MethodGet, "/v1/ca", "secret-token", nil)
	if resp.StatusCode != http.StatusOK || env["ok"] != true {
		t.Fatalf("get ca: status=%d env=%v", resp.StatusCode, env)
	}
	fp1 := env["data"].(map[string]any)["fingerprint_sha256"].(string)

	resp, env = doReq(http.MethodPost, "/v1/ca/regenerate", "secret-token", nil)
	if resp.StatusCode != http.StatusOK || env["ok"] != true {
		t.Fatalf("regen ca: status=%d env=%v", resp.StatusCode, env)
	}
	fp2 := env["data"].(map[string]any)["fingerprint_sha256"].(string)
	if fp1 == fp2 {
		t.Fatalf("expected fingerprint to change after regenerate")
	}

	// 4. POST /v1/start & POST /v1/stop
	resp, env = doReq(http.MethodPost, "/v1/start", "secret-token", map[string]any{
		"mode":          "explicit",
		"explicit_bind": "127.0.0.1",
		"explicit_port": 0,
		"mitm_https":    true,
	})
	if resp.StatusCode != http.StatusOK || env["ok"] != true {
		t.Fatalf("start: status=%d env=%v", resp.StatusCode, env)
	}
	if env["data"].(map[string]any)["running"] != true {
		t.Fatalf("expected running=true after start: %v", env)
	}

	// 5. Flows endpoints: seed a flow, list, get detail, clear
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("replayed"))
	}))
	defer upstream.Close()

	upHost, upPortStr, _ := net.SplitHostPort(upstream.Listener.Addr().String())
	upPort, _ := strconv.Atoi(upPortStr)
	id := st.Create(&store.FlowDetail{
		FlowSummary: store.FlowSummary{
			Scheme: "http",
			Method: "GET",
			Host:   upHost,
			Port:   upPort,
			Path:   "/ping",
			URL:    upstream.URL + "/ping",
			State:  "done",
			Status: 200,
		},
	})

	resp, env = doReq(http.MethodGet, "/v1/flows?since=0&limit=10&wait_ms=10", "secret-token", nil)
	if resp.StatusCode != http.StatusOK || env["ok"] != true {
		t.Fatalf("list flows: status=%d env=%v", resp.StatusCode, env)
	}
	flows := env["data"].(map[string]any)["flows"].([]any)
	if len(flows) != 1 {
		t.Fatalf("expected 1 flow, got %d", len(flows))
	}

	resp, env = doReq(http.MethodGet, "/v1/flows/"+strconv.FormatUint(id, 10), "secret-token", nil)
	if resp.StatusCode != http.StatusOK || env["ok"] != true {
		t.Fatalf("get flow: status=%d env=%v", resp.StatusCode, env)
	}

	resp, env = doReq(http.MethodGet, "/v1/flows/99999", "secret-token", nil)
	if resp.StatusCode != http.StatusNotFound || env["ok"] != false {
		t.Fatalf("missing flow: status=%d env=%v", resp.StatusCode, env)
	}

	// Replay endpoint
	resp, env = doReq(http.MethodPost, "/v1/flows/"+strconv.FormatUint(id, 10)+"/replay", "secret-token", nil)
	if resp.StatusCode != http.StatusOK || env["ok"] != true {
		t.Fatalf("replay flow: status=%d env=%v", resp.StatusCode, env)
	}
	replayedData := env["data"].(map[string]any)
	if replayedData["client_ip"] != "replay" || int(replayedData["status"].(float64)) != 200 {
		t.Fatalf("unexpected replay response: %v", replayedData)
	}

	resp, env = doReq(http.MethodPost, "/v1/flows/clear", "secret-token", nil)
	if resp.StatusCode != http.StatusOK || env["ok"] != true {
		t.Fatalf("clear flows: status=%d env=%v", resp.StatusCode, env)
	}

	resp, env = doReq(http.MethodPost, "/v1/stop", "secret-token", nil)
	if resp.StatusCode != http.StatusOK || env["ok"] != true {
		t.Fatalf("stop: status=%d env=%v", resp.StatusCode, env)
	}
	if env["data"].(map[string]any)["running"] != false {
		t.Fatalf("expected running=false after stop: %v", env)
	}

	// Verify raw HTTP/1.1 wire headers directly over TCP
	rawConn, err := net.Dial("tcp", ts.Listener.Addr().String())
	if err != nil {
		t.Fatalf("raw dial: %v", err)
	}
	defer rawConn.Close()
	_, _ = rawConn.Write([]byte("GET /v1/health HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer secret-token\r\n\r\n"))
	rawResp, err := io.ReadAll(rawConn)
	if err != nil {
		t.Fatalf("raw read: %v", err)
	}
	rawStr := string(rawResp)
	for _, want := range []string{"Content-Type: application/json\r\n", "Content-Length: ", "Connection: close\r\n"} {
		if !strings.Contains(rawStr, want) {
			t.Fatalf("raw HTTP response missing %q:\n%s", want, rawStr)
		}
	}
}
