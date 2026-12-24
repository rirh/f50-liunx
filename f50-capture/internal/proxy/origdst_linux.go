//go:build linux

package proxy

import (
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"syscall"
	"unsafe"
)

const (
	soOriginalDst = 80 // SO_ORIGINAL_DST (IPv4) and IP6T_SO_ORIGINAL_DST (IPv6)
)

// originalDst extracts the pre-NAT destination IP and port for a redirected Linux TCP connection.
func originalDst(conn net.Conn) (string, int, error) {
	tcpConn, ok := conn.(*net.TCPConn)
	if !ok {
		return "", 0, errors.New("connection is not *net.TCPConn")
	}

	rawConn, err := tcpConn.SyscallConn()
	if err != nil {
		return "", 0, fmt.Errorf("syscall conn: %w", err)
	}

	isIPv6 := false
	if localAddr, ok := tcpConn.LocalAddr().(*net.TCPAddr); ok && localAddr.IP != nil {
		if localAddr.IP.To4() == nil {
			isIPv6 = true
		}
	}

	var (
		host    string
		port    int
		sockErr error
	)

	ctrlErr := rawConn.Control(func(fd uintptr) {
		if isIPv6 {
			var addr syscall.RawSockaddrInet6
			size := uint32(unsafe.Sizeof(addr))
			_, _, errno := syscall.Syscall6(
				syscall.SYS_GETSOCKOPT,
				fd,
				uintptr(syscall.SOL_IPV6),
				uintptr(soOriginalDst),
				uintptr(unsafe.Pointer(&addr)),
				uintptr(unsafe.Pointer(&size)),
				0,
			)
			if errno != 0 {
				sockErr = fmt.Errorf("getsockopt(IP6T_SO_ORIGINAL_DST): %w", errno)
				return
			}
			ip := net.IP(addr.Addr[:])
			if ip4 := ip.To4(); ip4 != nil {
				host = ip4.String()
			} else {
				host = ip.String()
			}
			port = int(ntohs(addr.Port))
			return
		}

		var addr syscall.RawSockaddrInet4
		size := uint32(unsafe.Sizeof(addr))
		_, _, errno := syscall.Syscall6(
			syscall.SYS_GETSOCKOPT,
			fd,
			uintptr(syscall.SOL_IP),
			uintptr(soOriginalDst),
			uintptr(unsafe.Pointer(&addr)),
			uintptr(unsafe.Pointer(&size)),
			0,
		)
		if errno != 0 {
			sockErr = fmt.Errorf("getsockopt(SO_ORIGINAL_DST): %w", errno)
			return
		}
		host = net.IP(addr.Addr[:]).String()
		port = int(ntohs(addr.Port))
	})
	if ctrlErr != nil {
		return "", 0, ctrlErr
	}
	if sockErr != nil {
		return "", 0, sockErr
	}
	return host, port, nil
}

func ntohs(v uint16) uint16 {
	var b [2]byte
	binary.LittleEndian.PutUint16(b[:], v)
	return binary.BigEndian.Uint16(b[:])
}
