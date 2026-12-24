package proxy

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// upstreamDialer dials target TCP endpoints either directly or through an HTTP/SOCKS5 upstream proxy.
type upstreamDialer struct {
	proxyURL *url.URL
	dialer   net.Dialer
}

func newUpstreamDialer(rawProxy string) (*upstreamDialer, error) {
	d := &upstreamDialer{
		dialer: net.Dialer{
			Timeout:   15 * time.Second,
			KeepAlive: 30 * time.Second,
		},
	}
	rawProxy = strings.TrimSpace(rawProxy)
	if rawProxy == "" {
		return d, nil
	}
	u, err := url.Parse(rawProxy)
	if err != nil {
		return nil, fmt.Errorf("parse upstream_proxy: %w", err)
	}
	switch strings.ToLower(u.Scheme) {
	case "http", "socks5", "socks5h":
	default:
		return nil, fmt.Errorf("unsupported upstream_proxy scheme %q (supported: http, socks5)", u.Scheme)
	}
	if u.Host == "" {
		return nil, errors.New("upstream_proxy missing host")
	}
	d.proxyURL = u
	return d, nil
}

func (d *upstreamDialer) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	if d.proxyURL == nil {
		return d.dialer.DialContext(ctx, network, addr)
	}
	switch strings.ToLower(d.proxyURL.Scheme) {
	case "http":
		return d.dialHTTPConnect(ctx, addr)
	case "socks5", "socks5h":
		return d.dialSOCKS5(ctx, addr)
	default:
		return nil, fmt.Errorf("unsupported upstream_proxy scheme %q", d.proxyURL.Scheme)
	}
}

func (d *upstreamDialer) dialHTTPConnect(ctx context.Context, targetAddr string) (net.Conn, error) {
	proxyAddr := d.proxyURL.Host
	if _, _, err := net.SplitHostPort(proxyAddr); err != nil {
		proxyAddr = net.JoinHostPort(proxyAddr, "8080")
	}
	conn, err := d.dialer.DialContext(ctx, "tcp", proxyAddr)
	if err != nil {
		return nil, fmt.Errorf("dial http upstream proxy: %w", err)
	}

	req := &http.Request{
		Method: http.MethodConnect,
		URL:    &url.URL{Opaque: targetAddr},
		Host:   targetAddr,
		Header: make(http.Header),
	}
	if d.proxyURL.User != nil {
		pass, _ := d.proxyURL.User.Password()
		cred := base64.StdEncoding.EncodeToString([]byte(d.proxyURL.User.Username() + ":" + pass))
		req.Header.Set("Proxy-Authorization", "Basic "+cred)
	}

	if err := req.Write(conn); err != nil {
		conn.Close()
		return nil, fmt.Errorf("write CONNECT to upstream proxy: %w", err)
	}

	br := bufio.NewReader(conn)
	resp, err := http.ReadResponse(br, req)
	if err != nil {
		conn.Close()
		return nil, fmt.Errorf("read CONNECT response from upstream proxy: %w", err)
	}
	resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		conn.Close()
		return nil, fmt.Errorf("upstream proxy CONNECT failed: %s", resp.Status)
	}

	if br.Buffered() > 0 {
		return newPeekConn(conn, br), nil
	}
	return conn, nil
}

func (d *upstreamDialer) dialSOCKS5(ctx context.Context, targetAddr string) (net.Conn, error) {
	proxyAddr := d.proxyURL.Host
	if _, _, err := net.SplitHostPort(proxyAddr); err != nil {
		proxyAddr = net.JoinHostPort(proxyAddr, "1080")
	}
	conn, err := d.dialer.DialContext(ctx, "tcp", proxyAddr)
	if err != nil {
		return nil, fmt.Errorf("dial socks5 upstream proxy: %w", err)
	}

	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
		defer func() { _ = conn.SetDeadline(time.Time{}) }()
	}

	// 1. Greeting / auth negotiation
	var methods []byte
	if d.proxyURL.User != nil {
		methods = []byte{0x00, 0x02}
	} else {
		methods = []byte{0x00}
	}
	greeting := append([]byte{0x05, byte(len(methods))}, methods...)
	if _, err := conn.Write(greeting); err != nil {
		conn.Close()
		return nil, fmt.Errorf("socks5 write greeting: %w", err)
	}

	var resp [2]byte
	if _, err := io.ReadFull(conn, resp[:]); err != nil {
		conn.Close()
		return nil, fmt.Errorf("socks5 read greeting: %w", err)
	}
	if resp[0] != 0x05 {
		conn.Close()
		return nil, fmt.Errorf("socks5 invalid version %d", resp[0])
	}
	switch resp[1] {
	case 0x00:
		// No authentication
	case 0x02:
		if d.proxyURL.User == nil {
			conn.Close()
			return nil, errors.New("socks5 proxy requires username/password")
		}
		user := d.proxyURL.User.Username()
		pass, _ := d.proxyURL.User.Password()
		if len(user) > 255 || len(pass) > 255 {
			conn.Close()
			return nil, errors.New("socks5 credentials too long")
		}
		authBuf := make([]byte, 0, 3+len(user)+len(pass))
		authBuf = append(authBuf, 0x01, byte(len(user)))
		authBuf = append(authBuf, user...)
		authBuf = append(authBuf, byte(len(pass)))
		authBuf = append(authBuf, pass...)
		if _, err := conn.Write(authBuf); err != nil {
			conn.Close()
			return nil, fmt.Errorf("socks5 write auth: %w", err)
		}
		var authResp [2]byte
		if _, err := io.ReadFull(conn, authResp[:]); err != nil {
			conn.Close()
			return nil, fmt.Errorf("socks5 read auth: %w", err)
		}
		if authResp[1] != 0x00 {
			conn.Close()
			return nil, errors.New("socks5 authentication failed")
		}
	default:
		conn.Close()
		return nil, fmt.Errorf("socks5 unsupported auth method 0x%02x", resp[1])
	}

	// 2. CONNECT request
	host, portStr, err := net.SplitHostPort(targetAddr)
	if err != nil {
		conn.Close()
		return nil, fmt.Errorf("socks5 split target addr: %w", err)
	}
	port, err := strconv.Atoi(portStr)
	if err != nil || port < 1 || port > 65535 {
		conn.Close()
		return nil, fmt.Errorf("socks5 invalid target port %q", portStr)
	}

	req := []byte{0x05, 0x01, 0x00}
	if ip := net.ParseIP(host); ip != nil {
		if ip4 := ip.To4(); ip4 != nil {
			req = append(req, 0x01)
			req = append(req, ip4...)
		} else {
			req = append(req, 0x04)
			req = append(req, ip.To16()...)
		}
	} else {
		if len(host) > 255 {
			conn.Close()
			return nil, errors.New("socks5 domain too long")
		}
		req = append(req, 0x03, byte(len(host)))
		req = append(req, host...)
	}
	var portBytes [2]byte
	binary.BigEndian.PutUint16(portBytes[:], uint16(port))
	req = append(req, portBytes[:]...)

	if _, err := conn.Write(req); err != nil {
		conn.Close()
		return nil, fmt.Errorf("socks5 write connect: %w", err)
	}

	// 3. CONNECT reply
	var repHdr [4]byte
	if _, err := io.ReadFull(conn, repHdr[:]); err != nil {
		conn.Close()
		return nil, fmt.Errorf("socks5 read connect reply: %w", err)
	}
	if repHdr[0] != 0x05 {
		conn.Close()
		return nil, fmt.Errorf("socks5 invalid reply version %d", repHdr[0])
	}
	if repHdr[1] != 0x00 {
		conn.Close()
		return nil, fmt.Errorf("socks5 connect failed with code 0x%02x", repHdr[1])
	}

	var addrLen int
	switch repHdr[3] {
	case 0x01:
		addrLen = 4
	case 0x04:
		addrLen = 16
	case 0x03:
		var l [1]byte
		if _, err := io.ReadFull(conn, l[:]); err != nil {
			conn.Close()
			return nil, fmt.Errorf("socks5 read domain len: %w", err)
		}
		addrLen = int(l[0])
	default:
		conn.Close()
		return nil, fmt.Errorf("socks5 invalid reply address type 0x%02x", repHdr[3])
	}

	discard := make([]byte, addrLen+2)
	if _, err := io.ReadFull(conn, discard); err != nil {
		conn.Close()
		return nil, fmt.Errorf("socks5 read bind addr: %w", err)
	}

	return conn, nil
}
