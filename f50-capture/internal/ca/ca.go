package ca

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"fmt"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	rootCommonName   = "F50 Capture Root CA"
	rootOrganization = "F50 Linux"
	maxLeafCacheSize = 512
)

// Info describes the active Root CA certificate.
type Info struct {
	CertPEM           string `json:"cert_pem"`
	FingerprintSHA256 string `json:"fingerprint_sha256"`
	Subject           string `json:"subject"`
	NotAfter          string `json:"not_after"`
}

// Manager holds the Root CA keypair and a bounded cache of generated leaf certificates.
type Manager struct {
	mu          sync.RWMutex
	dir         string
	rootCert    *x509.Certificate
	rootKey     *ecdsa.PrivateKey
	rootCertPEM []byte
	fingerprint string

	cache      map[string]*tls.Certificate
	cacheOrder []string
}

// NewManager loads an existing Root CA from dir or generates and persists a new one.
func NewManager(dir string) (*Manager, error) {
	if dir == "" {
		return nil, errors.New("ca directory must not be empty")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, fmt.Errorf("create ca dir: %w", err)
	}

	m := &Manager{
		dir:   dir,
		cache: make(map[string]*tls.Certificate),
	}

	if err := m.loadExisting(); err == nil {
		return m, nil
	}

	if err := m.generateAndSaveLocked(); err != nil {
		return nil, err
	}
	return m, nil
}

func (m *Manager) certPath() string { return filepath.Join(m.dir, "ca.crt") }
func (m *Manager) keyPath() string  { return filepath.Join(m.dir, "ca.key") }

func (m *Manager) loadExisting() error {
	certPEM, err := os.ReadFile(m.certPath())
	if err != nil {
		return err
	}
	keyPEM, err := os.ReadFile(m.keyPath())
	if err != nil {
		return err
	}

	certBlock, _ := pem.Decode(certPEM)
	if certBlock == nil {
		return errors.New("invalid ca.crt PEM")
	}
	cert, err := x509.ParseCertificate(certBlock.Bytes)
	if err != nil {
		return fmt.Errorf("parse ca.crt: %w", err)
	}

	keyBlock, _ := pem.Decode(keyPEM)
	if keyBlock == nil {
		return errors.New("invalid ca.key PEM")
	}
	var key *ecdsa.PrivateKey
	if k, err := x509.ParseECPrivateKey(keyBlock.Bytes); err == nil {
		key = k
	} else if pkcs8, err2 := x509.ParsePKCS8PrivateKey(keyBlock.Bytes); err2 == nil {
		ecKey, ok := pkcs8.(*ecdsa.PrivateKey)
		if !ok {
			return errors.New("ca.key is not an ECDSA private key")
		}
		key = ecKey
	} else {
		return fmt.Errorf("parse ca.key: %w", err)
	}

	m.rootCert = cert
	m.rootKey = key
	m.rootCertPEM = certPEM
	m.fingerprint = formatSHA256Fingerprint(cert.Raw)
	return nil
}

func (m *Manager) generateAndSaveLocked() error {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return fmt.Errorf("generate root key: %w", err)
	}

	serial, err := randomSerial()
	if err != nil {
		return fmt.Errorf("generate root serial: %w", err)
	}

	pubDER, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		return fmt.Errorf("marshal root public key: %w", err)
	}
	ski := sha256.Sum256(pubDER)

	now := time.Now().UTC()
	tmpl := &x509.Certificate{
		SerialNumber: serial,
		Subject: pkix.Name{
			CommonName:   rootCommonName,
			Organization: []string{rootOrganization},
		},
		NotBefore:             now.Add(-5 * time.Minute),
		NotAfter:              now.AddDate(10, 0, 0),
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
		BasicConstraintsValid: true,
		IsCA:                  true,
		SubjectKeyId:          ski[:20],
	}

	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		return fmt.Errorf("create root certificate: %w", err)
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		return fmt.Errorf("parse generated root certificate: %w", err)
	}

	certPEM := pem.EncodeToMemory(&pem.Block{
		Type:  "CERTIFICATE",
		Bytes: der,
	})
	keyDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		return fmt.Errorf("marshal root private key: %w", err)
	}
	keyPEM := pem.EncodeToMemory(&pem.Block{
		Type:  "EC PRIVATE KEY",
		Bytes: keyDER,
	})

	if err := writeFileAtomic(m.certPath(), certPEM, 0o644); err != nil {
		return fmt.Errorf("write ca.crt: %w", err)
	}
	if err := writeFileAtomic(m.keyPath(), keyPEM, 0o600); err != nil {
		return fmt.Errorf("write ca.key: %w", err)
	}

	m.rootCert = cert
	m.rootKey = key
	m.rootCertPEM = certPEM
	m.fingerprint = formatSHA256Fingerprint(cert.Raw)
	m.cache = make(map[string]*tls.Certificate)
	m.cacheOrder = nil
	return nil
}

// Regenerate replaces the Root CA on disk and flushes the leaf certificate cache.
func (m *Manager) Regenerate() (Info, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if err := m.generateAndSaveLocked(); err != nil {
		return Info{}, err
	}
	return m.infoLocked(), nil
}

// Info returns metadata and PEM bytes for the current Root CA.
func (m *Manager) Info() Info {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.infoLocked()
}

func (m *Manager) infoLocked() Info {
	return Info{
		CertPEM:           string(m.rootCertPEM),
		FingerprintSHA256: m.fingerprint,
		Subject:           m.rootCert.Subject.String(),
		NotAfter:          m.rootCert.NotAfter.UTC().Format(time.RFC3339),
	}
}

// RootCert returns a copy of the parsed Root CA certificate.
func (m *Manager) RootCert() *x509.Certificate {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.rootCert
}

// CertForHost returns a cached or newly generated leaf certificate signed by the Root CA.
func (m *Manager) CertForHost(host string) (*tls.Certificate, error) {
	norm := normalizeHost(host)
	if norm == "" {
		return nil, errors.New("empty host for leaf certificate")
	}

	now := time.Now().UTC()
	m.mu.RLock()
	if cached, ok := m.cache[norm]; ok {
		if cached.Leaf != nil && cached.Leaf.NotAfter.After(now.Add(24*time.Hour)) {
			m.mu.RUnlock()
			return cached, nil
		}
	}
	rootCert := m.rootCert
	rootKey := m.rootKey
	m.mu.RUnlock()

	leafKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, fmt.Errorf("generate leaf key: %w", err)
	}
	serial, err := randomSerial()
	if err != nil {
		return nil, fmt.Errorf("generate leaf serial: %w", err)
	}

	tmpl := &x509.Certificate{
		SerialNumber: serial,
		Subject: pkix.Name{
			CommonName: norm,
		},
		NotBefore:             now.Add(-5 * time.Minute),
		NotAfter:              now.AddDate(1, 0, 0),
		KeyUsage:              x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true,
		IsCA:                  false,
	}

	if ip := net.ParseIP(norm); ip != nil {
		tmpl.IPAddresses = []net.IP{ip}
	} else {
		tmpl.DNSNames = []string{norm}
	}

	der, err := x509.CreateCertificate(rand.Reader, tmpl, rootCert, &leafKey.PublicKey, rootKey)
	if err != nil {
		return nil, fmt.Errorf("sign leaf certificate: %w", err)
	}
	parsedLeaf, err := x509.ParseCertificate(der)
	if err != nil {
		return nil, fmt.Errorf("parse leaf certificate: %w", err)
	}

	tlsCert := &tls.Certificate{
		Certificate: [][]byte{der, rootCert.Raw},
		PrivateKey:  leafKey,
		Leaf:        parsedLeaf,
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	// Ensure CA wasn't regenerated while we were signing the leaf cert.
	if m.rootCert != rootCert {
		return tlsCert, nil
	}
	if _, exists := m.cache[norm]; !exists {
		if len(m.cacheOrder) >= maxLeafCacheSize {
			evict := m.cacheOrder[0]
			m.cacheOrder = m.cacheOrder[1:]
			delete(m.cache, evict)
		}
		m.cacheOrder = append(m.cacheOrder, norm)
	}
	m.cache[norm] = tlsCert
	return tlsCert, nil
}

func normalizeHost(host string) string {
	h := strings.TrimSpace(host)
	if h == "" {
		return ""
	}
	if splitHost, _, err := net.SplitHostPort(h); err == nil {
		h = splitHost
	}
	h = strings.TrimPrefix(h, "[")
	h = strings.TrimSuffix(h, "]")
	h = strings.TrimSuffix(h, ".")
	return strings.ToLower(h)
}

func randomSerial() (*big.Int, error) {
	limit := new(big.Int).Lsh(big.NewInt(1), 128)
	n, err := rand.Int(rand.Reader, limit)
	if err != nil {
		return nil, err
	}
	if n.Sign() == 0 {
		n.SetInt64(1)
	}
	return n, nil
}

func formatSHA256Fingerprint(der []byte) string {
	sum := sha256.Sum256(der)
	parts := make([]string, len(sum))
	for i, b := range sum {
		parts[i] = fmt.Sprintf("%02X", b)
	}
	return strings.Join(parts, ":")
}

func writeFileAtomic(path string, data []byte, perm os.FileMode) error {
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, perm); err != nil {
		return err
	}
	if err := os.Chmod(tmp, perm); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}
