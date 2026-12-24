package proxy

import (
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"f50-capture/internal/store"
)

// Replay re-sends a previously captured HTTP/HTTPS flow through the engine's upstream dialer
// and records the replayed exchange as a new flow in the store.
func (e *Engine) Replay(ctx context.Context, flowID uint64) (*store.FlowDetail, error) {
	orig, ok := e.store.Get(flowID)
	if !ok {
		return nil, ErrFlowNotFound
	}

	bodyBytes, err := base64.StdEncoding.DecodeString(orig.ReqBodyB64)
	if err != nil {
		return nil, fmt.Errorf("decode captured request body: %w", err)
	}

	scheme := orig.Scheme
	if scheme == "" {
		scheme = "http"
	}
	port := orig.Port
	if port <= 0 {
		if scheme == "https" {
			port = 443
		} else {
			port = 80
		}
	}
	path := orig.Path
	if path == "" {
		path = "/"
	}
	fullURL := orig.URL
	if fullURL == "" {
		fullURL = buildFullURL(scheme, orig.Host, port, path)
	}

	req, err := http.NewRequestWithContext(ctx, orig.Method, fullURL, bytes.NewReader(bodyBytes))
	if err != nil {
		return nil, fmt.Errorf("build replay request: %w", err)
	}

	for _, kv := range orig.ReqHeaders {
		k := kv[0]
		v := kv[1]
		lower := strings.ToLower(k)
		if lower == "content-length" || lower == "proxy-connection" || lower == "proxy-authorization" {
			continue
		}
		if lower == "host" {
			req.Host = v
			continue
		}
		req.Header.Add(k, v)
	}

	cfg, _, dialer := e.snapshotRuntime()
	startTime := time.Now()

	newID := e.store.Create(&store.FlowDetail{
		FlowSummary: store.FlowSummary{
			StartedAt: startTime.UnixMilli(),
			ClientIP:  "replay",
			Scheme:    scheme,
			Method:    orig.Method,
			Host:      orig.Host,
			Port:      port,
			Path:      path,
			URL:       fullURL,
			Protocol:  "HTTP/1.1",
			ReqSize:   int64(len(bodyBytes)),
			State:     "pending",
		},
		ReqHeaders:       headersToPairs(req.Header),
		ResHeaders:       [][2]string{},
		ReqBodyB64:       base64.StdEncoding.EncodeToString(bodyBytes),
		ReqBodyTruncated: orig.ReqBodyTruncated,
		TLSSNI:           orig.TLSSNI,
	})

	targetDialAddr := net.JoinHostPort(orig.Host, strconv.Itoa(port))
	sni := orig.TLSSNI
	if sni == "" && scheme == "https" {
		sni = orig.Host
	}

	transport := e.newTransport(dialer, targetDialAddr, sni, cfg.InsecureSkipVerify)
	defer transport.CloseIdleConnections()

	resp, err := transport.RoundTrip(req)
	if err != nil {
		e.store.Update(newID, func(f *store.FlowDetail) {
			f.DurationMs = time.Since(startTime).Milliseconds()
			f.State = "error"
			f.Error = err.Error()
		})
		detail, _ := e.store.Get(newID)
		return detail, nil
	}

	resCap := newCaptureReader(resp.Body, cfg.MaxBodyBytes)
	_, readErr := io.Copy(io.Discard, resCap)
	_ = resCap.Close()

	rawResBody := resCap.buf.Bytes()
	decodedResBody, wasDecoded := decodeBodyIfGzip(rawResBody, resp.Header.Get("Content-Encoding"), cfg.MaxBodyBytes)

	e.store.Update(newID, func(f *store.FlowDetail) {
		f.DurationMs = time.Since(startTime).Milliseconds()
		f.Protocol = resp.Proto
		f.Status = resp.StatusCode
		f.ContentType = resp.Header.Get("Content-Type")
		f.ResSize = resCap.total
		f.ResHeaders = headersToPairs(resp.Header)
		f.ResBodyB64 = base64.StdEncoding.EncodeToString(decodedResBody)
		f.ResBodyTruncated = resCap.truncated
		f.ResBodyDecoded = wasDecoded
		if readErr != nil {
			f.State = "error"
			f.Error = readErr.Error()
		} else {
			f.State = "done"
		}
	})

	detail, _ := e.store.Get(newID)
	return detail, nil
}
