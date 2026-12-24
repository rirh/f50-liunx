package proxy

import (
	"bufio"
	"context"
	"crypto/tls"
	"fmt"
	"net"
	"net/http"
	"strconv"
	"time"

	"f50-capture/internal/store"
)

func (e *Engine) handleExplicitConn(ctx context.Context, clientConn net.Conn) {
	defer clientConn.Close()

	br := bufio.NewReader(clientConn)
	clientIP := clientIPFromConn(clientConn)

	for {
		req, err := http.ReadRequest(br)
		if err != nil {
			return
		}

		if req.Method == http.MethodConnect {
			e.handleExplicitConnect(ctx, clientConn, req, clientIP)
			return
		}

		cfg, rules, dialer := e.snapshotRuntime()
		hostHeader := req.URL.Host
		if hostHeader == "" {
			hostHeader = req.Host
		}
		host, port := splitHostPortDefault(hostHeader, 80)
		targetDialAddr := net.JoinHostPort(host, strconv.Itoa(port))
		record := matchesHostFilter(host, rules)

		closeAfter := e.forwardHTTPRequest(
			ctx,
			clientConn,
			req,
			clientIP,
			"http",
			host,
			port,
			targetDialAddr,
			"",
			"",
			cfg,
			dialer,
			record,
		)
		if closeAfter || req.Close {
			return
		}
	}
}

func (e *Engine) handleExplicitConnect(ctx context.Context, clientConn net.Conn, req *http.Request, clientIP string) {
	cfg, rules, dialer := e.snapshotRuntime()
	host, port := splitHostPortDefault(req.Host, 443)
	targetAddr := net.JoinHostPort(host, strconv.Itoa(port))
	matched := matchesHostFilter(host, rules)

	if !cfg.MITMHTTPS || !matched {
		// Transparent TCP tunnel without decrypting TLS.
		startTime := time.Now()
		var flowID uint64
		if matched {
			flowID = e.store.Create(&store.FlowDetail{
				FlowSummary: store.FlowSummary{
					StartedAt: startTime.UnixMilli(),
					ClientIP:  clientIP,
					Scheme:    "https",
					Method:    http.MethodConnect,
					Host:      host,
					Port:      port,
					Path:      "/",
					URL:       buildFullURL("https", host, port, "/"),
					Protocol:  req.Proto,
					State:     "pending",
				},
				ReqHeaders: headersToPairs(req.Header),
				ResHeaders: [][2]string{},
				TLSSNI:     host,
			})
		}

		upstreamConn, err := dialer.DialContext(ctx, "tcp", targetAddr)
		if err != nil {
			if matched {
				e.store.Update(flowID, func(f *store.FlowDetail) {
					f.DurationMs = time.Since(startTime).Milliseconds()
					f.State = "error"
					f.Error = err.Error()
				})
			}
			_, _ = fmt.Fprintf(clientConn, "HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n")
			return
		}
		defer upstreamConn.Close()

		if _, err := clientConn.Write([]byte("HTTP/1.1 200 Connection Established\r\n\r\n")); err != nil {
			return
		}

		c2u, u2c := tunnelBidirectional(clientConn, upstreamConn)
		if matched {
			e.store.Update(flowID, func(f *store.FlowDetail) {
				f.DurationMs = time.Since(startTime).Milliseconds()
				f.Status = http.StatusOK
				f.ReqSize = c2u
				f.ResSize = u2c
				f.State = "done"
			})
		}
		return
	}

	// MITM HTTPS tunnel: acknowledge CONNECT, then perform TLS handshake using CA-signed leaf cert.
	if _, err := clientConn.Write([]byte("HTTP/1.1 200 Connection Established\r\n\r\n")); err != nil {
		return
	}

	var negotiatedSNI string
	tlsCfg := &tls.Config{
		NextProtos: []string{"http/1.1"},
		GetCertificate: func(chi *tls.ClientHelloInfo) (*tls.Certificate, error) {
			certHost := chi.ServerName
			if certHost == "" {
				certHost = host
			}
			negotiatedSNI = certHost
			return e.ca.CertForHost(certHost)
		},
	}

	tlsConn := tls.Server(clientConn, tlsCfg)
	if err := tlsConn.HandshakeContext(ctx); err != nil {
		return
	}
	defer tlsConn.Close()

	state := tlsConn.ConnectionState()
	if negotiatedSNI == "" {
		negotiatedSNI = state.ServerName
	}
	if negotiatedSNI == "" {
		negotiatedSNI = host
	}

	e.serveHTTPStream(
		ctx,
		tlsConn,
		bufio.NewReader(tlsConn),
		"https",
		targetAddr,
		host,
		port,
		negotiatedSNI,
		state.NegotiatedProtocol,
	)
}
