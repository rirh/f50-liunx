package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"sync"
)

const defaultATTimeoutSec = 15

// ATClient sends serialized AT commands through OpenWrt's ubus `f50.at send`
// endpoint so we never touch /dev/smd* directly.
type ATClient struct {
	mu      sync.Mutex
	timeout int
	logger  *slog.Logger
}

type atSendRequest struct {
	Command string `json:"command"`
	Confirm bool   `json:"confirm"`
	Timeout int    `json:"timeout"`
}

type atSendResponse struct {
	ReplyLines []string `json:"reply_lines"`
	Status     string   `json:"status"`
	Job        string   `json:"job"`
}

type atSendEnvelope struct {
	Ok    bool            `json:"ok"`
	Error string          `json:"error"`
	Data  *atSendResponse `json:"data"`
	// Legacy/flat fallback
	ReplyLines []string `json:"reply_lines"`
	Status     string   `json:"status"`
	Job        string   `json:"job"`
}

func NewATClient(logger *slog.Logger) *ATClient {
	if logger == nil {
		logger = slog.Default()
	}
	return &ATClient{
		timeout: defaultATTimeoutSec,
		logger:  logger.With("component", "at"),
	}
}

// SendRaw executes a single AT command via `ubus call f50.at send` and returns
// the reply lines and terminal status string (e.g. "OK", "ERROR", "+CME ERROR: ...").
func (c *ATClient) SendRaw(ctx context.Context, command string) ([]string, string, error) {
	c.mu.Lock()
	defer c.mu.Unlock()

	payload, err := json.Marshal(atSendRequest{
		Command: command,
		Confirm: true,
		Timeout: c.timeout,
	})
	if err != nil {
		return nil, "", fmt.Errorf("marshaling f50.at request: %w", err)
	}

	c.logger.Debug("AT TX", "cmd", redactATCommand(command))

	cmd := exec.CommandContext(ctx, "ubus", "call", "f50.at", "send", string(payload))
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		errText := strings.TrimSpace(stderr.String())
		if errText == "" {
			errText = strings.TrimSpace(stdout.String())
		}
		return nil, "", fmt.Errorf("ubus f50.at send %q: %w (%s)", redactATCommand(command), err, errText)
	}

	var env atSendEnvelope
	if err := json.Unmarshal(stdout.Bytes(), &env); err != nil {
		return nil, "", fmt.Errorf("decoding f50.at response for %q: %w (raw=%q)", redactATCommand(command), err, strings.TrimSpace(stdout.String()))
	}
	if env.Error != "" {
		return nil, "", fmt.Errorf("f50.at error for %q: %s", redactATCommand(command), env.Error)
	}
	resp := atSendResponse{ReplyLines: env.ReplyLines, Status: env.Status, Job: env.Job}
	if env.Data != nil {
		resp = *env.Data
	}
	if resp.Job != "" {
		return nil, "", fmt.Errorf("f50.at command %q deferred to background job %s", redactATCommand(command), resp.Job)
	}

	c.logger.Debug("AT RX", "cmd", redactATCommand(command), "status", resp.Status, "lines", len(resp.ReplyLines))
	return resp.ReplyLines, resp.Status, nil
}

// Send executes a single AT command and requires an "OK" final status.
func (c *ATClient) Send(ctx context.Context, command string) ([]string, error) {
	lines, status, err := c.SendRaw(ctx, command)
	if err != nil {
		return nil, err
	}
	if !strings.EqualFold(strings.TrimSpace(status), "OK") {
		return lines, fmt.Errorf("AT command %q failed: status=%q lines=%q", redactATCommand(command), status, strings.Join(lines, " | "))
	}
	return lines, nil
}

func redactATCommand(cmd string) string {
	upper := strings.ToUpper(strings.TrimSpace(cmd))
	if strings.HasPrefix(upper, "AT+CGLA=") {
		// Keep channel and length, omit raw AKA challenge/response hex in logs.
		parts := strings.SplitN(cmd, ",", 3)
		if len(parts) == 3 {
			return parts[0] + "," + parts[1] + ",\"<redacted>\""
		}
	}
	return cmd
}

var digitsOnlyRe = regexp.MustCompile(`[0-9]{15,20}`)

// QueryIMEI reads the 15-digit IMEI via AT+CGSN.
func (c *ATClient) QueryIMEI(ctx context.Context) (string, error) {
	lines, err := c.Send(ctx, "AT+CGSN")
	if err != nil {
		return "", err
	}
	for _, line := range lines {
		line = strings.TrimSpace(line)
		line = strings.TrimPrefix(line, "+CGSN:")
		line = strings.Trim(strings.TrimSpace(line), `"`)
		if match := digitsOnlyRe.FindString(line); len(match) >= 15 {
			return match[:15], nil
		}
	}
	return "", errors.New("AT+CGSN returned no 15-digit IMEI")
}

// QueryIMSI reads the IMSI via AT+CIMI.
func (c *ATClient) QueryIMSI(ctx context.Context) (string, error) {
	lines, err := c.Send(ctx, "AT+CIMI")
	if err != nil {
		return "", err
	}
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if match := digitsOnlyRe.FindString(line); len(match) >= 14 && len(match) <= 16 {
			return match, nil
		}
	}
	return "", errors.New("AT+CIMI returned no IMSI")
}

// QueryICCID reads the ICCID via AT+CCID or AT+ICCID.
func (c *ATClient) QueryICCID(ctx context.Context) (string, error) {
	for _, cmd := range []string{"AT+CCID", "AT+ICCID"} {
		lines, err := c.Send(ctx, cmd)
		if err != nil {
			continue
		}
		for _, line := range lines {
			line = strings.TrimSpace(line)
			if _, after, ok := strings.Cut(line, ":"); ok {
				line = strings.TrimSpace(after)
			}
			line = strings.Trim(line, `"`)
			if len(line) >= 18 && len(line) <= 22 && isHexOrDigits(line) {
				return strings.ToUpper(line), nil
			}
		}
	}
	return "", errors.New("unable to query ICCID via AT+CCID/AT+ICCID")
}

// QuerySMSC reads the SMS service center number via AT+CSCA?.
func (c *ATClient) QuerySMSC(ctx context.Context) (string, error) {
	lines, err := c.Send(ctx, "AT+CSCA?")
	if err != nil {
		return "", err
	}
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(strings.ToUpper(line), "+CSCA:") {
			continue
		}
		rest := strings.TrimSpace(line[len("+CSCA:"):])
		first, _, _ := strings.Cut(rest, ",")
		addr := strings.Trim(strings.TrimSpace(first), `"`)
		if addr != "" {
			return addr, nil
		}
	}
	return "", errors.New("AT+CSCA? returned no SMSC address")
}

// QueryPANI attempts to build a valid E-UTRAN P-Access-Network-Info header
// value from AT+CEREG? / AT+C5GREG? and the SIM PLMN. ims-go requires E-UTRAN
// format: 3GPP-E-UTRAN-{FDD,TDD};utran-cell-id-3gpp=<PLMN><TAC(4hex)><CID(7hex)>.
func (c *ATClient) QueryPANI(ctx context.Context, plmn string) string {
	plmn = strings.TrimSpace(plmn)
	if len(plmn) != 5 && len(plmn) != 6 {
		plmn = "46000"
	}

	// Best-effort query of TAC and Cell ID from CEREG/C5GREG (mode=2 format: +CEREG: <n>,<stat>,"<tac>","<ci>",<act>).
	for _, cmd := range []string{"AT+CEREG?", "AT+C5GREG?"} {
		lines, err := c.Send(ctx, cmd)
		if err != nil {
			continue
		}
		for _, line := range lines {
			tac, ci, ok := parseRegCell(line)
			if ok {
				return fmt.Sprintf("3GPP-E-UTRAN-TDD;utran-cell-id-3gpp=%s%s%s", plmn, tac, ci)
			}
		}
	}

	// Valid syntactically-compliant fallback for China Mobile TDD (5-digit PLMN + 4-hex TAC + 7-hex Cell ID).
	return fmt.Sprintf("3GPP-E-UTRAN-TDD;utran-cell-id-3gpp=%s00010000001", plmn)
}

func parseRegCell(line string) (tac, ci string, ok bool) {
	line = strings.TrimSpace(line)
	_, rest, found := strings.Cut(line, ":")
	if !found {
		return "", "", false
	}
	fields := splitCSVRespectingQuotes(rest)
	if len(fields) < 4 {
		return "", "", false
	}
	rawTAC := strings.ToUpper(strings.Trim(strings.TrimSpace(fields[2]), `"`))
	rawCI := strings.ToUpper(strings.Trim(strings.TrimSpace(fields[3]), `"`))
	if rawTAC == "" || rawCI == "" || !isHexString(rawTAC) || !isHexString(rawCI) {
		return "", "", false
	}
	tacVal, err := strconv.ParseUint(rawTAC, 16, 32)
	if err != nil {
		return "", "", false
	}
	ciVal, err := strconv.ParseUint(rawCI, 16, 64)
	if err != nil {
		return "", "", false
	}
	return fmt.Sprintf("%04X", tacVal&0xFFFF), fmt.Sprintf("%07X", ciVal&0x0FFFFFFF), true
}

func splitCSVRespectingQuotes(s string) []string {
	var out []string
	var cur strings.Builder
	inQuotes := false
	for i := 0; i < len(s); i++ {
		ch := s[i]
		switch ch {
		case '"':
			inQuotes = !inQuotes
			cur.WriteByte(ch)
		case ',':
			if inQuotes {
				cur.WriteByte(ch)
			} else {
				out = append(out, strings.TrimSpace(cur.String()))
				cur.Reset()
			}
		default:
			cur.WriteByte(ch)
		}
	}
	out = append(out, strings.TrimSpace(cur.String()))
	return out
}

func isHexOrDigits(s string) bool {
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')) {
			return false
		}
	}
	return len(s) > 0
}

func isHexString(s string) bool {
	return isHexOrDigits(s)
}
