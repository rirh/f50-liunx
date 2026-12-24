package ca

import (
	"crypto/x509"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestManagerGenerateReloadAndLeafCerts(t *testing.T) {
	dir := t.TempDir()

	mgr, err := NewManager(dir)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	// Verify file permissions on ca.key
	keyStat, err := os.Stat(filepath.Join(dir, "ca.key"))
	if err != nil {
		t.Fatalf("stat ca.key: %v", err)
	}
	if perm := keyStat.Mode().Perm(); perm != 0o600 {
		t.Fatalf("ca.key perm = %#o, want 0600", perm)
	}

	info := mgr.Info()
	if !strings.Contains(info.Subject, "F50 Capture Root CA") {
		t.Fatalf("unexpected subject: %q", info.Subject)
	}
	if !strings.Contains(info.CertPEM, "BEGIN CERTIFICATE") {
		t.Fatalf("missing PEM header in cert_pem")
	}
	if info.FingerprintSHA256 == "" || info.NotAfter == "" {
		t.Fatalf("expected non-empty fingerprint and not_after: %+v", info)
	}

	// Reload from disk and confirm same CA fingerprint
	reloaded, err := NewManager(dir)
	if err != nil {
		t.Fatalf("reload NewManager: %v", err)
	}
	if reloaded.Info().FingerprintSHA256 != info.FingerprintSHA256 {
		t.Fatalf("reloaded fingerprint = %s, want %s", reloaded.Info().FingerprintSHA256, info.FingerprintSHA256)
	}

	// Verify DNS leaf cert against root CA
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM([]byte(info.CertPEM)) {
		t.Fatalf("AppendCertsFromPEM failed")
	}

	dnsCert, err := mgr.CertForHost("Example.COM:443")
	if err != nil {
		t.Fatalf("CertForHost(dns): %v", err)
	}
	if dnsCert.Leaf == nil {
		t.Fatalf("expected parsed Leaf cert")
	}
	if _, err := dnsCert.Leaf.Verify(x509.VerifyOptions{
		DNSName:   "example.com",
		Roots:     pool,
		KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}); err != nil {
		t.Fatalf("verify DNS leaf cert: %v", err)
	}

	// Confirm cache hit returns same pointer
	dnsCert2, err := mgr.CertForHost("example.com")
	if err != nil {
		t.Fatalf("CertForHost(dns cached): %v", err)
	}
	if dnsCert2 != dnsCert {
		t.Fatalf("expected cached leaf certificate pointer")
	}

	// Verify IP leaf cert
	ipCert, err := mgr.CertForHost("127.0.0.1:8443")
	if err != nil {
		t.Fatalf("CertForHost(ip): %v", err)
	}
	if len(ipCert.Leaf.IPAddresses) != 1 || !ipCert.Leaf.IPAddresses[0].Equal(net.ParseIP("127.0.0.1")) {
		t.Fatalf("unexpected IP SANs: %v", ipCert.Leaf.IPAddresses)
	}
	if _, err := ipCert.Leaf.Verify(x509.VerifyOptions{
		DNSName:   "127.0.0.1",
		Roots:     pool,
		KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}); err != nil {
		t.Fatalf("verify IP leaf cert: %v", err)
	}

	// Regenerate CA and verify fingerprint changes and cache is flushed
	newInfo, err := mgr.Regenerate()
	if err != nil {
		t.Fatalf("Regenerate: %v", err)
	}
	if newInfo.FingerprintSHA256 == info.FingerprintSHA256 {
		t.Fatalf("expected new fingerprint after Regenerate")
	}

	newPool := x509.NewCertPool()
	newPool.AppendCertsFromPEM([]byte(newInfo.CertPEM))

	dnsCertAfter, err := mgr.CertForHost("example.com")
	if err != nil {
		t.Fatalf("CertForHost after Regenerate: %v", err)
	}
	if dnsCertAfter == dnsCert {
		t.Fatalf("expected cache flush after Regenerate")
	}
	if _, err := dnsCertAfter.Leaf.Verify(x509.VerifyOptions{
		DNSName:   "example.com",
		Roots:     newPool,
		KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}); err != nil {
		t.Fatalf("verify leaf cert against regenerated CA: %v", err)
	}
}
