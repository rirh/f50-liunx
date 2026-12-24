//go:build !linux

package proxy

import (
	"errors"
	"net"
)

// originalDst is only implemented on Linux where SO_ORIGINAL_DST is available.
func originalDst(conn net.Conn) (string, int, error) {
	return "", 0, errors.New("transparent proxy SO_ORIGINAL_DST is only supported on Linux")
}
