package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/damonto/ims-go"
	"github.com/damonto/ims-go/lte"
)

type options struct {
	iface          string
	cid            int
	apn            string
	pdnType        string
	pcscf          string
	skipPDNSetup   bool
	pdnWait        time.Duration
	imei           string
	smsc           string
	transport      string
	pani           string
	registerExp    time.Duration
	privateID      string
	publicID       string
	homeDomain     string
	userAgent      string
	sipPort        int
	ipsecAlg       string
	ipsecEAlg      string
	ipsecMode      string
	sendTo         string
	sendText       string
	ubusSMSIngest  bool
	debug          bool
}

func parseFlags() options {
	var opt options
	flag.StringVar(&opt.iface, "iface", "sipa_eth1", "IMS PDN network interface name")
	flag.IntVar(&opt.cid, "cid", 2, "PDP context ID bound to the IMS interface")
	flag.StringVar(&opt.apn, "apn", lte.DefaultAPN, "IMS APN name")
	flag.StringVar(&opt.pdnType, "pdn-type", lte.DefaultPDNType, "IMS PDN IP family: ipv4, ipv6, or ipv4v6")
	flag.StringVar(&opt.pcscf, "pcscf", "", "comma-separated P-CSCF IP override/fallback (used first if set, or when AT+CGCONTRDP omits P-CSCF)")
	flag.BoolVar(&opt.skipPDNSetup, "skip-pdn-setup", false, "skip AT+CGDCONT/CGACT/CGDATA and reuse existing interface state")
	flag.DurationVar(&opt.pdnWait, "pdn-wait", 15*time.Second, "max time to wait for global IPv6/IPv4 address on --iface")
	flag.StringVar(&opt.imei, "imei", "", "15-digit UE IMEI (auto-queried via AT+CGSN if omitted)")
	flag.StringVar(&opt.smsc, "smsc", "", "SMS service center number override (auto-queried from USIM / AT+CSCA? if omitted)")
	flag.StringVar(&opt.transport, "transport", "udp", "IMS SIP transport: udp or tcp")
	flag.StringVar(&opt.pani, "pani", "", "P-Access-Network-Info override (auto-derived if omitted)")
	flag.DurationVar(&opt.registerExp, "register-expires", 0, "IMS REGISTER Expires duration override (0 = ims-go default)")
	flag.StringVar(&opt.privateID, "private-identity", "", "IMS Private User Identity (IMPI) override")
	flag.StringVar(&opt.publicID, "public-identity", "", "IMS Public User Identity (IMPU) override")
	flag.StringVar(&opt.homeDomain, "home-domain", "", "IMS home domain override")
	flag.StringVar(&opt.userAgent, "user-agent", "ZTE-F50/1.0", "SIP User-Agent header")
	flag.IntVar(&opt.sipPort, "sip-port", 0, "IMS P-CSCF SIP port override (0 = 5060)")
	flag.StringVar(&opt.ipsecAlg, "ipsec-alg", "hmac-md5-96,hmac-sha-1-96", "comma-separated IPsec integrity algorithms")
	flag.StringVar(&opt.ipsecEAlg, "ipsec-ealg", "null,aes-cbc", "comma-separated IPsec encryption algorithms")
	flag.StringVar(&opt.ipsecMode, "ipsec-mode", "trans", "comma-separated IPsec modes (trans, UDP-enc-tun)")
	flag.StringVar(&opt.sendTo, "send-to", "", "optional destination MSISDN for a one-shot test SMS after registration")
	flag.StringVar(&opt.sendText, "send-text", "", "optional text body for --send-to test SMS")
	flag.BoolVar(&opt.ubusSMSIngest, "ubus-sms-ingest", true, "forward incoming IMS SMS to `ubus call f50.daemon sms_ingest`")
	flag.BoolVar(&opt.debug, "debug", false, "enable verbose debug logging")
	flag.Parse()
	return opt
}

func main() {
	opt := parseFlags()

	level := new(slog.LevelVar)
	level.Set(slog.LevelInfo)
	if opt.debug {
		level.Set(slog.LevelDebug)
	}
	logger := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: level}))
	slog.SetDefault(logger)

	if err := run(opt, logger); err != nil {
		logger.Error("f50-ims exited with error", "err", err)
		os.Exit(1)
	}
}

func run(opt options, logger *slog.Logger) error {
	if (opt.sendTo == "") != (opt.sendText == "") {
		return errors.New("--send-to and --send-text must be provided together")
	}

	pcscfOverrides, err := parseIPList(opt.pcscf)
	if err != nil {
		return fmt.Errorf("parsing --pcscf: %w", err)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	at := NewATClient(logger)

	imei := strings.TrimSpace(opt.imei)
	if imei == "" {
		imei, err = at.QueryIMEI(ctx)
		if err != nil {
			return fmt.Errorf("auto-querying IMEI via AT+CGSN (pass --imei to override): %w", err)
		}
		logger.Info("queried IMEI", "imei", imei)
	}

	smsc := strings.TrimSpace(opt.smsc)
	if smsc == "" {
		if queried, err := at.QuerySMSC(ctx); err == nil {
			smsc = queried
			logger.Info("queried SMSC via AT+CSCA?", "smsc", smsc)
		} else {
			logger.Debug("AT+CSCA? fallback unavailable; will rely on USIM EF_SMSP", "err", err)
		}
	}

	pani := strings.TrimSpace(opt.pani)
	if pani == "" {
		plmn := "46000"
		if imsi, err := at.QueryIMSI(ctx); err == nil && len(imsi) >= 5 {
			plmn = imsi[:5]
		}
		pani = at.QueryPANI(ctx, plmn)
		logger.Info("resolved P-Access-Network-Info", "pani", pani)
	}

	reader := NewUBusSIMReader(at, logger)
	pdn := &F50PDNProvider{
		AT:             at,
		Interface:      opt.iface,
		CID:            opt.cid,
		PCSCFOverrides: pcscfOverrides,
		SkipSetup:      opt.skipPDNSetup,
		AddrWait:       opt.pdnWait,
		Logger:         logger,
	}

	cfg := &ims.Config{
		Logger: logger,
		Terminal: ims.TerminalInfo{
			ID:     imei,
			Vendor: "ZTE",
			Model:  "F50",
		},
		Access: ims.VoLTE(lte.Config{
			PDN:               pdn,
			APN:               opt.apn,
			PDNType:           opt.pdnType,
			AccessNetworkInfo: pani,
		}),
		IMS: ims.ServiceConfig{
			Transport:                 opt.transport,
			PrivateIdentity:           opt.privateID,
			PublicIdentity:            opt.publicID,
			HomeDomain:                opt.homeDomain,
			UserAgent:                 opt.userAgent,
			AccessNetworkInfo:         pani,
			RegisterExpires:           opt.registerExp,
			SIPServerPort:             opt.sipPort,
			ServiceCenter:             smsc,
			IMEI:                      imei,
			IPSecIntegrityAlgorithms:  splitList(opt.ipsecAlg),
			IPSecEncryptionAlgorithms: splitList(opt.ipsecEAlg),
			IPSecModes:                splitList(opt.ipsecMode),
		},
	}

	client, err := ims.New(reader, cfg)
	if err != nil {
		return fmt.Errorf("creating IMS client: %w", err)
	}
	defer func() {
		if err := client.Close(); err != nil {
			logger.Warn("closing IMS client", "err", err)
		}
	}()

	clientEvents := client.Events()
	defer clientEvents.Close()
	go watchClientEvents(client, clientEvents, logger)

	smsEvents := client.SMS().Events()
	defer smsEvents.Close()
	go watchSMSEvents(ctx, smsEvents, opt.ubusSMSIngest, logger)

	voiceEvents := client.Voice().Events()
	defer voiceEvents.Close()
	go watchVoiceEvents(voiceEvents, logger)

	logger.Info("connecting to IMS over VoLTE/5G SA", "iface", opt.iface, "cid", opt.cid, "transport", opt.transport)
	if err := client.Connect(ctx); err != nil {
		return fmt.Errorf("connecting IMS client: %w", err)
	}

	reg := client.Registration()
	logger.Info(
		"IMS registered",
		"registered", reg.Registered,
		"msisdn", reg.MSISDN,
		"associated_uris", reg.AssociatedURIs,
	)

	if opt.sendTo != "" {
		sendCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
		defer cancel()
		sub, err := client.SMS().Send(sendCtx, opt.sendTo, opt.sendText)
		if err != nil {
			return fmt.Errorf("sending test SMS: %w", err)
		}
		defer sub.Close()
		logger.Info("submitted test SMS", "id", sub.ID, "to", sub.To, "segments", sub.SegmentCount)
		go func() {
			for update := range sub.Updates {
				logger.Info(
					"SMS submission update",
					"id", update.SubmissionID,
					"segment", fmt.Sprintf("%d/%d", update.SegmentIndex+1, update.SegmentCount),
					"state", update.State.String(),
					"rp_cause", update.RPCause,
					"has_rp_cause", update.HasRPCause,
				)
			}
		}()
	}

	<-ctx.Done()
	logger.Info("shutting down f50-ims")
	return nil
}

func watchClientEvents(client *ims.Client, events *ims.Events, logger *slog.Logger) {
	stateCh := events.State
	errCh := events.Errors
	regCh := events.RegistrationChanged
	for stateCh != nil || errCh != nil || regCh != nil {
		select {
		case state, ok := <-stateCh:
			if !ok {
				stateCh = nil
				continue
			}
			logger.Info(
				"IMS client state",
				"status", state.Status,
				"active", state.Active,
				"connecting", state.Connecting,
				"reconnecting", state.Reconnecting,
			)
		case err, ok := <-errCh:
			if !ok {
				errCh = nil
				continue
			}
			logger.Error("IMS client async error", "err", err)
		case _, ok := <-regCh:
			if !ok {
				regCh = nil
				continue
			}
			reg := client.Registration()
			logger.Info(
				"IMS registration changed",
				"registered", reg.Registered,
				"msisdn", reg.MSISDN,
				"associated_uris", reg.AssociatedURIs,
			)
		}
	}
}

func watchSMSEvents(ctx context.Context, events *ims.SMSEvents, forwardUbus bool, logger *slog.Logger) {
	inCh := events.Incoming
	repCh := events.Reports
	for inCh != nil || repCh != nil {
		select {
		case msg, ok := <-inCh:
			if !ok {
				inCh = nil
				continue
			}
			logger.Info(
				"IMS SMS received",
				"call_id", msg.CallID,
				"from", msg.From,
				"from_uri", msg.FromURI,
				"to", msg.To,
				"service_center", msg.ServiceCenter,
				"received_at", msg.ReceivedAt.Format(time.RFC3339),
				"text", msg.Text,
			)
			if forwardUbus {
				if err := forwardSMSToUbus(ctx, msg); err != nil {
					logger.Warn("forwarding SMS to ubus f50.daemon sms_ingest failed", "err", err)
				}
			}
		case rep, ok := <-repCh:
			if !ok {
				repCh = nil
				continue
			}
			logger.Info(
				"IMS SMS status report",
				"submission_id", rep.SubmissionID,
				"recipient", rep.Recipient,
				"service_center", rep.ServiceCenter,
				"ref", rep.MessageReference,
				"status", rep.Status,
			)
		}
	}
}

func watchVoiceEvents(events *ims.VoiceEvents, logger *slog.Logger) {
	inCh := events.Incoming
	evCh := events.Events
	dtmfCh := events.DTMF
	for inCh != nil || evCh != nil || dtmfCh != nil {
		select {
		case call, ok := <-inCh:
			if !ok {
				inCh = nil
				continue
			}
			callID := ""
			if call.Call != nil {
				callID = call.Call.ID()
			}
			logger.Info(
				"IMS incoming voice call (SIP INVITE)",
				"call_id", callID,
				"from", call.From,
				"from_uri", call.FromURI,
				"from_number", call.FromNumber,
				"received_at", call.ReceivedAt.Format(time.RFC3339),
			)
		case ev, ok := <-evCh:
			if !ok {
				evCh = nil
				continue
			}
			logger.Info(
				"IMS voice call event",
				"call_id", ev.CallID,
				"state", ev.State,
				"hold", ev.Hold,
				"cause", ev.Cause,
			)
		case dtmf, ok := <-dtmfCh:
			if !ok {
				dtmfCh = nil
				continue
			}
			logger.Info("IMS voice DTMF", "call_id", dtmf.CallID, "digit", dtmf.Digit)
		}
	}
}

type smsIngestPayload struct {
	From          string `json:"from"`
	FromURI       string `json:"from_uri,omitempty"`
	To            string `json:"to,omitempty"`
	ServiceCenter string `json:"service_center,omitempty"`
	Text          string `json:"text"`
	CallID        string `json:"call_id,omitempty"`
	ReceivedAt    int64  `json:"received_at"`
}

func forwardSMSToUbus(ctx context.Context, msg ims.SMS) error {
	payload, err := json.Marshal(smsIngestPayload{
		From:          msg.From,
		FromURI:       msg.FromURI,
		To:            msg.To,
		ServiceCenter: msg.ServiceCenter,
		Text:          msg.Text,
		CallID:        msg.CallID,
		ReceivedAt:    msg.ReceivedAt.Unix(),
	})
	if err != nil {
		return err
	}
	callCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(callCtx, "ubus", "call", "f50.daemon", "sms_ingest", string(payload))
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("%w (%s)", err, strings.TrimSpace(stderr.String()))
	}
	return nil
}

func parseIPList(raw string) ([]net.IP, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	parts := strings.Split(raw, ",")
	ips := make([]net.IP, 0, len(parts))
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		ip := net.ParseIP(part)
		if ip == nil {
			return nil, fmt.Errorf("invalid IP address %q", part)
		}
		ips = append(ips, ip)
	}
	return ips, nil
}

func splitList(raw string) []string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part != "" {
			out = append(out, part)
		}
	}
	return out
}
