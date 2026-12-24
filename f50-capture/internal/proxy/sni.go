package proxy

import (
	"bufio"
	"encoding/binary"
	"errors"
	"io"
	"net"
)

// peekConn wraps a net.Conn so already-peeked bytes from a bufio.Reader are replayed on Read.
type peekConn struct {
	net.Conn
	br *bufio.Reader
}

func newPeekConn(conn net.Conn, br *bufio.Reader) *peekConn {
	return &peekConn{Conn: conn, br: br}
}

func (c *peekConn) Read(p []byte) (int, error) {
	return c.br.Read(p)
}

// isTLSClientHello checks whether the first 2 bytes look like a TLS Handshake record (0x16 0x03).
func isTLSClientHello(b []byte) bool {
	return len(b) >= 2 && b[0] == 0x16 && b[1] == 0x03
}

// peekClientHelloSNI peeks a TLS ClientHello record from br without consuming it,
// returning the SNI hostname if present.
func peekClientHelloSNI(br *bufio.Reader) (string, error) {
	hdr, err := br.Peek(5)
	if err != nil {
		return "", err
	}
	if hdr[0] != 0x16 || hdr[1] != 0x03 {
		return "", errors.New("not a TLS handshake record")
	}
	recordLen := int(binary.BigEndian.Uint16(hdr[3:5]))
	if recordLen <= 0 || recordLen > 16384+2048 {
		return "", errors.New("invalid TLS record length")
	}

	// Ensure bufio.Reader buffer can hold the full record header + payload.
	total := 5 + recordLen
	buf, err := br.Peek(total)
	if err != nil && !errors.Is(err, bufio.ErrBufferFull) && !errors.Is(err, io.EOF) {
		return "", err
	}
	if len(buf) < 9 {
		return "", errors.New("truncated TLS handshake")
	}
	return parseClientHelloSNI(buf[5:])
}

// parseClientHelloSNI parses a TLS Handshake payload (starting at handshake type) to extract SNI.
func parseClientHelloSNI(data []byte) (string, error) {
	// Handshake header: 1 byte type (0x01 = ClientHello) + 3 bytes length
	if len(data) < 4 {
		return "", errors.New("truncated handshake header")
	}
	if data[0] != 0x01 {
		return "", errors.New("not a ClientHello message")
	}
	hsLen := int(data[1])<<16 | int(data[2])<<8 | int(data[3])
	pos := 4
	end := pos + hsLen
	if end > len(data) {
		end = len(data)
	}

	// Client version (2) + Random (32)
	if pos+34 > end {
		return "", errors.New("truncated ClientHello version/random")
	}
	pos += 34

	// Session ID: 1-byte length + bytes
	if pos+1 > end {
		return "", errors.New("truncated session id length")
	}
	sessLen := int(data[pos])
	pos += 1 + sessLen
	if pos > end {
		return "", errors.New("truncated session id")
	}

	// Cipher Suites: 2-byte length + bytes
	if pos+2 > end {
		return "", errors.New("truncated cipher suites length")
	}
	csLen := int(binary.BigEndian.Uint16(data[pos : pos+2]))
	pos += 2 + csLen
	if pos > end {
		return "", errors.New("truncated cipher suites")
	}

	// Compression Methods: 1-byte length + bytes
	if pos+1 > end {
		return "", errors.New("truncated compression methods length")
	}
	compLen := int(data[pos])
	pos += 1 + compLen
	if pos > end {
		return "", errors.New("truncated compression methods")
	}

	// Extensions (optional)
	if pos == end {
		return "", nil
	}
	if pos+2 > end {
		return "", errors.New("truncated extensions length")
	}
	extTotalLen := int(binary.BigEndian.Uint16(data[pos : pos+2]))
	pos += 2
	extEnd := pos + extTotalLen
	if extEnd > end {
		extEnd = end
	}

	for pos+4 <= extEnd {
		extType := binary.BigEndian.Uint16(data[pos : pos+2])
		extLen := int(binary.BigEndian.Uint16(data[pos+2 : pos+4]))
		pos += 4
		if pos+extLen > extEnd {
			break
		}
		if extType == 0x0000 { // server_name
			extData := data[pos : pos+extLen]
			if len(extData) < 2 {
				return "", nil
			}
			listLen := int(binary.BigEndian.Uint16(extData[0:2]))
			p := 2
			listEnd := p + listLen
			if listEnd > len(extData) {
				listEnd = len(extData)
			}
			for p+3 <= listEnd {
				nameType := extData[p]
				nameLen := int(binary.BigEndian.Uint16(extData[p+1 : p+3]))
				p += 3
				if p+nameLen > listEnd {
					break
				}
				if nameType == 0x00 { // host_name
					return string(extData[p : p+nameLen]), nil
				}
				p += nameLen
			}
			return "", nil
		}
		pos += extLen
	}
	return "", nil
}
