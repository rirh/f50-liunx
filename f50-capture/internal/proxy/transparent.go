package proxy

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"net"
	"strconv"
	"time"

	"f50-capture/internal/store"
)

var httpMethodPrefixes = [][]byte{
	[]byte("GET "),
	[]byte("POST "),
	[]byte("PUT "),
	[]byte("DELETE "),
	[]byte("HEAD "),
	[]byte("OPTIONS "),
	[]byte("PATCH "),
	[]byte("CONNECT "),
	[]byte("TRACE "),
}

func looksLikeHTTP(peek []byte) bool {
	for _, p := range httpMethodPrefixes {
		if bytes.HasPrefix(peek, p) {
			return true
		}
	}
	return false
}

func (e *Engine) handleTransparentConn(ctx context.Context, clientConn net.Conn) {
	defer clientConn.Close()

	origIP, origPort, err := originalDst(clientConn)
	if err != nil {
		return
	}
	e.handleTransparentWithDst(ctx, clientConn, origIP, origPort)
}

func (e *Engine) handleTransparentWithDst(ctx context.Context, clientConn net.Conn, origIP string, origPort int) {
	// Use a 16 KiB bufio.Reader so peeking a full TLS ClientHello record succeeds without losing bytes.
	br := bufio.NewReaderSize(clientConn, 16384)
	first2, err := br.Peek(2)
	if err != nil {
		return
	}

	pConn := newPeekConn(clientConn, br)
	origAddr := net.JoinHostPort(origIP, strconv.Itoa(origPort))

	if isTLSClientHello(first2) {
		sni, _ := peekClientHelloSNI(br)
		cfg, rules, dialer := e.snapshotRuntime()
		targetHost := sni
		if targetHost == "" {
			targetHost = origIP
		}
		matched := matchesHostFilter(targetHost, rules)

		if cfg.MITMHTTPS && matched {
			var negotiatedSNI string
			tlsCfg := &tls.Config{
				NextProtos: []string{"http/1.1"},
				GetCertificate: func(chi *tls.ClientHelloInfo) (*tls.Certificate, error) {
					certHost := chi.ServerName
					if certHost == "" {
						certHost = targetHost
					}
					negotiatedSNI = certHost
					return e.ca.CertForHost(certHost)
				},
			}

			tlsConn := tls.Server(pConn, tlsCfg)
			if err := tlsConn.HandshakeContext(ctx); err != nil {
				return
			}
			defer tlsConn.Close()

			state := tlsConn.ConnectionState()
			if negotiatedSNI == "" {
				negotiatedSNI = state.ServerName
			}
			if negotiatedSNI == "" {
				negotiatedSNI = targetHost
			}

			e.serveHTTPStream(
				ctx,
				tlsConn,
				bufio.NewReader(tlsConn),
				"https",
				origAddr,
				targetHost,
				origPort,
				negotiatedSNI,
				state.NegotiatedProtocol,
			)
			return
		}

		// Passthrough TLS tunnel
		dialTarget := origAddr
		if cfg.UpstreamProxy != "" && sni != "" {
			dialTarget = net.JoinHostPort(sni, strconv.Itoa(origPort))
		}
		startTime := time.Now()
		var flowID uint64
		if matched {
			flowID = e.store.Create(&store.FlowDetail{
				FlowSummary: store.FlowSummary{
					StartedAt: startTime.UnixMilli(),
					ClientIP:  clientIPFromConn(clientConn),
					Scheme:    "https",
					Method:    "TLS",
					Host:      targetHost,
					Port:      origPort,
					Path:      "/",
					URL:       buildFullURL("https", targetHost, origPort, "/"),
					Protocol:  "TLS",
					State:     "pending",
				},
				ReqHeaders: [][2]string{},
				ResHeaders: [][2]string{},
				TLSSNI:     sni,
			})
		}

		upstreamConn, err := dialer.DialContext(ctx, "tcp", dialTarget)
		if err != nil {
			if matched {
				e.store.Update(flowID, func(f *store.FlowDetail) {
					f.DurationMs = time.Since(startTime).Milliseconds()
					f.State = "error"
					f.Error = err.Error()
				})
			}
			return
		}
		defer upstreamConn.Close()

		c2u, u2c := tunnelBidirectional(pConn, upstreamConn)
		if matched {
			e.store.Update(flowID, func(f *store.FlowDetail) {
				f.DurationMs = time.Since(startTime).Milliseconds()
				f.ReqSize = c2u
				f.ResSize = u2c
				f.State = "done"
			})
		}
		return
	}

	// Check if plain HTTP
	peek8, _ := br.Peek(8)
	if looksLikeHTTP(peek8) {
		e.serveHTTPStream(
			ctx,
			pConn,
			br,
			"http",
			origAddr,
			origIP,
			origPort,
			"",
			"",
		)
		return
	}

	// Non-HTTP, non-TLS raw TCP passthrough
	_, _, dialer := e.snapshotRuntime()
	upstreamConn, err := dialer.DialContext(ctx, "tcp", origAddr)
	if err != nil {
		return
	}
	defer upstreamConn.Close()
	tunnelBidirectional(pConn, upstreamConn)
}
