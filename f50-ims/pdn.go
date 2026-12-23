package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/damonto/ims-go/lte"
)

const (
	defaultPDNAddrWait  = 15 * time.Second
	defaultPDNPollDelay = 500 * time.Millisecond
)

// F50PDNProvider brings up (or reuses) the Unisoc T760 IMS PDN on sipa_eth1
// (CID 2) and reports its local IPv6/IPv4 addresses and P-CSCF candidates.
type F50PDNProvider struct {
	AT             *ATClient
	Interface      string
	CID            int
	PCSCFOverrides []net.IP
	SkipSetup      bool
	AddrWait       time.Duration
	Logger         *slog.Logger
}

var _ lte.IMSPDNProvider = (*F50PDNProvider)(nil)

type f50PDNSession struct {
	info      lte.PDNInfo
	logger    *slog.Logger
	closeOnce sync.Once
}

var _ lte.PDNSession = (*f50PDNSession)(nil)

func (s *f50PDNSession) Info() lte.PDNInfo {
	return s.info.Clone()
}

func (s *f50PDNSession) Close() error {
	s.closeOnce.Do(func() {
		if s.logger != nil {
			s.logger.Debug("closing IMS PDN session handle", "iface", s.info.InterfaceName)
		}
	})
	return nil
}

func (p *F50PDNProvider) OpenIMSPDN(ctx context.Context, req lte.PDNRequest) (lte.PDNSession, error) {
	logger := p.Logger
	if logger == nil {
		logger = slog.Default()
	}
	logger = logger.With("component", "pdn", "iface", p.Interface, "cid", p.CID)

	apn := strings.TrimSpace(req.APN)
	if apn == "" {
		apn = lte.DefaultAPN
	}
	pdpType := atPDPType(req.PDNType)

	v4, v6, _ := ifaceGlobalAddrs(p.Interface)
	discoveredPCSCFs, active := p.queryCGCONTRDP(ctx, p.CID)

	if !p.SkipSetup && (!active || (v6 == nil && v4 == nil)) {
		logger.Info("activating IMS PDN context", "apn", apn, "pdp_type", pdpType)
		if _, err := p.AT.Send(ctx, fmt.Sprintf(`AT+CGDCONT=%d,"%s","%s","",0,0,0,2`, p.CID, pdpType, apn)); err != nil {
			return nil, fmt.Errorf("configuring IMS PDP context (CID %d): %w", p.CID, err)
		}
		if _, err := p.AT.Send(ctx, fmt.Sprintf("AT+CGACT=1,%d", p.CID)); err != nil {
			return nil, fmt.Errorf("activating IMS PDP context (CID %d): %w", p.CID, err)
		}
		if _, err := p.AT.Send(ctx, fmt.Sprintf(`AT+CGDATA="M-ETHER",%d`, p.CID)); err != nil {
			return nil, fmt.Errorf("binding IMS data path M-ETHER (CID %d): %w", p.CID, err)
		}
		p.ensureSLAACSysctls(ctx, logger)
		discoveredPCSCFs, _ = p.queryCGCONTRDP(ctx, p.CID)
	} else {
		p.ensureSLAACSysctls(ctx, logger)
	}

	waitBudget := p.AddrWait
	if waitBudget <= 0 {
		waitBudget = defaultPDNAddrWait
	}
	v4, v6, err := waitForIfaceAddrs(ctx, p.Interface, waitBudget)
	if err != nil {
		return nil, fmt.Errorf("waiting for global IP on %s: %w", p.Interface, err)
	}

	pcscfs := mergeIPs(p.PCSCFOverrides, discoveredPCSCFs)
	if len(pcscfs) == 0 {
		return nil, fmt.Errorf("no P-CSCF addresses found from AT+CGCONTRDP=%d and no --pcscf override provided", p.CID)
	}

	info := lte.PDNInfo{
		InterfaceName: p.Interface,
		LocalIPv4:     v4,
		LocalIPv6:     v6,
		PCSCFIPs:      pcscfs,
		VoPSKnown:     true,
		VoPSSupported: true,
	}

	logger.Info(
		"IMS PDN ready",
		"local_ipv6", ipStringOrEmpty(v6),
		"local_ipv4", ipStringOrEmpty(v4),
		"pcscf", formatIPList(pcscfs),
	)

	return &f50PDNSession{
		info:   info,
		logger: logger,
	}, nil
}

func (p *F50PDNProvider) ensureSLAACSysctls(ctx context.Context, logger *slog.Logger) {
	sysctls := map[string]string{
		"accept_ra":        "2",
		"accept_ra_defrtr": "0",
		"autoconf":         "1",
	}
	for key, val := range sysctls {
		path := filepath.Join("/proc/sys/net/ipv6/conf", p.Interface, key)
		if err := os.WriteFile(path, []byte(val+"\n"), 0o644); err != nil {
			logger.Debug("setting IPv6 sysctl failed", "path", path, "val", val, "err", err)
		}
	}
	// Best-effort bring interface up in case it is DOWN.
	cmd := exec.CommandContext(ctx, "ip", "link", "set", p.Interface, "up")
	if out, err := cmd.CombinedOutput(); err != nil {
		logger.Debug("ip link set up skipped/failed", "err", err, "out", strings.TrimSpace(string(out)))
	}
}

func (p *F50PDNProvider) queryCGCONTRDP(ctx context.Context, cid int) ([]net.IP, bool) {
	lines, err := p.AT.Send(ctx, fmt.Sprintf("AT+CGCONTRDP=%d", cid))
	if err != nil {
		return nil, false
	}
	var pcscfs []net.IP
	active := false
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(strings.ToUpper(line), "+CGCONTRDP:") {
			continue
		}
		active = true
		rest := strings.TrimSpace(line[len("+CGCONTRDP:"):])
		fields := splitCSVRespectingQuotes(rest)
		// 3GPP TS 27.007 +CGCONTRDP fields:
		// 0:cid, 1:bearer_id, 2:apn, 3:local_addr_and_mask, 4:gw_addr,
		// 5:dns_prim, 6:dns_sec, 7:pcscf_prim, 8:pcscf_sec, ...
		for i := 7; i < len(fields); i++ {
			raw := strings.Trim(strings.TrimSpace(fields[i]), `"`)
			if raw == "" {
				continue
			}
			if ip := parseATIPAddress(raw); ip != nil {
				pcscfs = appendUniqueIP(pcscfs, ip)
			}
		}
	}
	return pcscfs, active
}

// parseATIPAddress parses standard IPv4/IPv6 strings as well as 3GPP TS 27.007
// 16-octet dotted-decimal IPv6 strings (e.g. "36.9.128.1.80.2.80.0.0.0.0.0.0.7.3.4").
func parseATIPAddress(raw string) net.IP {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	if ip := net.ParseIP(raw); ip != nil {
		if ip.IsUnspecified() {
			return nil
		}
		return ip
	}
	parts := strings.Split(raw, ".")
	if len(parts) == 16 {
		ip := make(net.IP, net.IPv6len)
		for i, part := range parts {
			v, err := strconv.Atoi(part)
			if err != nil || v < 0 || v > 255 {
				return nil
			}
			ip[i] = byte(v)
		}
		if ip.IsUnspecified() {
			return nil
		}
		return ip
	}
	return nil
}

func waitForIfaceAddrs(ctx context.Context, ifaceName string, budget time.Duration) (net.IP, net.IP, error) {
	deadline := time.Now().Add(budget)
	for {
		v4, v6, err := ifaceGlobalAddrs(ifaceName)
		if err == nil && (v6 != nil || v4 != nil) {
			return v4, v6, nil
		}
		if time.Now().After(deadline) {
			if err != nil {
				return nil, nil, err
			}
			return nil, nil, errors.New("timed out waiting for global IPv6/IPv4 address")
		}
		timer := time.NewTimer(defaultPDNPollDelay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil, nil, ctx.Err()
		case <-timer.C:
		}
	}
}

func ifaceGlobalAddrs(ifaceName string) (v4 net.IP, v6 net.IP, err error) {
	iface, err := net.InterfaceByName(ifaceName)
	if err != nil {
		return nil, nil, err
	}
	addrs, err := iface.Addrs()
	if err != nil {
		return nil, nil, err
	}
	for _, addr := range addrs {
		ipNet, ok := addr.(*net.IPNet)
		if !ok || ipNet.IP == nil {
			continue
		}
		ip := ipNet.IP
		if !ip.IsGlobalUnicast() || ip.IsLinkLocalUnicast() || ip.IsLoopback() {
			continue
		}
		if ip4 := ip.To4(); ip4 != nil {
			if v4 == nil {
				v4 = append(net.IP(nil), ip4...)
			}
			continue
		}
		if v6 == nil {
			v6 = append(net.IP(nil), ip.To16()...)
		}
	}
	return v4, v6, nil
}

func atPDPType(pdnType string) string {
	switch strings.ToLower(strings.TrimSpace(pdnType)) {
	case "ipv4":
		return "IP"
	case "ipv6":
		return "IPV6"
	default:
		return "IPV4V6"
	}
}

func mergeIPs(primary, secondary []net.IP) []net.IP {
	var out []net.IP
	for _, ip := range primary {
		out = appendUniqueIP(out, ip)
	}
	for _, ip := range secondary {
		out = appendUniqueIP(out, ip)
	}
	return out
}

func appendUniqueIP(list []net.IP, ip net.IP) []net.IP {
	if len(ip) == 0 {
		return list
	}
	if slices.ContainsFunc(list, ip.Equal) {
		return list
	}
	return append(list, append(net.IP(nil), ip...))
}

func ipStringOrEmpty(ip net.IP) string {
	if len(ip) == 0 {
		return ""
	}
	return ip.String()
}

func formatIPList(ips []net.IP) []string {
	out := make([]string, 0, len(ips))
	for _, ip := range ips {
		out = append(out, ip.String())
	}
	return out
}
