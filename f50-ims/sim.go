package main

import (
	"context"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"strings"
	"time"

	usimcard "github.com/damonto/wwan-go/sim/card"
	"github.com/damonto/wwan-go/sim/simfile"
)

const (
	// Verified China Mobile USIM AID on ZTE F50 (Unisoc T760).
	defaultUSIMAIDHex = "A0000000871002FF86FFFF89FFFFFFFF"

	crsmReadBinary  = 176
	crsmReadRecord  = 178
	crsmGetResponse = 192

	efDirID   uint16 = 0x2F00
	efICCIDID uint16 = 0x2FE2
	efIMSIID  uint16 = 0x6F07
	efADID    uint16 = 0x6FAD
)

// UBusSIMReader implements github.com/damonto/wwan-go/sim/card.Reader using
// AT+CRSM for SIM elementary file reads and AT+CCHO / AT+CGLA / AT+CCHC for
// USIM 3G AUTHENTICATE (IMS-AKA) over `ubus call f50.at send`.
type UBusSIMReader struct {
	at     *ATClient
	logger *slog.Logger
}

var _ usimcard.Reader = (*UBusSIMReader)(nil)

func NewUBusSIMReader(at *ATClient, logger *slog.Logger) *UBusSIMReader {
	if logger == nil {
		logger = slog.Default()
	}
	return &UBusSIMReader{
		at:     at,
		logger: logger.With("component", "sim-ubus"),
	}
}

func (r *UBusSIMReader) ListApplications(ctx context.Context) ([]usimcard.Application, error) {
	// Try reading EF_DIR (2F00) via AT+CRSM first so we discover the exact AIDs on the card.
	apps, err := r.readEFDir(ctx)
	if err == nil && len(apps) > 0 {
		return apps, nil
	}
	if err != nil {
		r.logger.Debug("EF_DIR read via AT+CRSM failed; falling back to default USIM AID", "err", err)
	}

	aid, _ := hex.DecodeString(defaultUSIMAIDHex)
	return []usimcard.Application{
		{
			AID:   aid,
			Label: "USIM",
		},
	}, nil
}

func (r *UBusSIMReader) readEFDir(ctx context.Context) ([]usimcard.Application, error) {
	attrs, err := r.crsmGetResponse(ctx, efDirID)
	if err != nil {
		return nil, err
	}
	if attrs.FileStructure != simfile.StructureLinearFixed || attrs.RecordCount == 0 || attrs.RecordSize == 0 {
		return nil, errors.New("EF_DIR is not a populated linear fixed file")
	}

	apps := make([]usimcard.Application, 0, attrs.RecordCount)
	for rec := uint16(1); rec <= attrs.RecordCount; rec++ {
		data, err := r.crsmReadRecord(ctx, efDirID, rec, attrs.RecordSize)
		if err != nil {
			continue
		}
		var parsed simfile.EFDirRecord
		if err := parsed.UnmarshalBinary(data); err != nil {
			continue
		}
		if len(parsed.AID) == 0 {
			continue
		}
		apps = append(apps, usimcard.Application{
			AID:   parsed.AID,
			Label: parsed.Label,
		})
	}
	return apps, nil
}

func (r *UBusSIMReader) FileAttributes(ctx context.Context, file usimcard.FileRef) (usimcard.FileAttributes, error) {
	fid, err := fileIDFromPath(file.Path)
	if err != nil {
		return usimcard.FileAttributes{}, err
	}

	attrs, err := r.crsmGetResponse(ctx, fid)
	if err == nil {
		return attrs, nil
	}

	// Fallback synthetic file attributes for essential files if AT+CRSM GET RESPONSE is restricted.
	if synth, synthErr := r.syntheticTransparent(ctx, fid); synthErr == nil {
		r.logger.Debug("using AT fallback for file attributes", "fid", fmt.Sprintf("%04X", fid), "crsm_err", err)
		return usimcard.FileAttributes{
			FileStructure: simfile.StructureTransparent,
			FileType:      simfile.FileTypeWorkingEF,
			FileSize:      uint16(len(synth)),
		}, nil
	}
	return usimcard.FileAttributes{}, err
}

func (r *UBusSIMReader) ReadTransparent(ctx context.Context, req usimcard.TransparentRead) ([]byte, error) {
	fid, err := fileIDFromPath(req.File.Path)
	if err != nil {
		return nil, err
	}

	length := req.Length
	if length == 0 {
		attrs, attrErr := r.FileAttributes(ctx, req.File)
		if attrErr != nil {
			return nil, attrErr
		}
		if req.Offset > attrs.FileSize {
			return nil, errors.New("reading transparent file: offset exceeds file size")
		}
		length = attrs.FileSize - req.Offset
	}

	data, err := r.crsmReadBinary(ctx, fid, req.Offset, length)
	if err == nil {
		return data, nil
	}

	if synth, synthErr := r.syntheticTransparent(ctx, fid); synthErr == nil {
		r.logger.Debug("using AT fallback for transparent read", "fid", fmt.Sprintf("%04X", fid), "crsm_err", err)
		if int(req.Offset) > len(synth) {
			return nil, errors.New("reading synthetic file: offset out of range")
		}
		end := len(synth)
		if req.Length > 0 && int(req.Offset)+int(req.Length) < end {
			end = int(req.Offset) + int(req.Length)
		}
		return synth[req.Offset:end], nil
	}
	return nil, err
}

func (r *UBusSIMReader) ReadRecord(ctx context.Context, req usimcard.RecordRead) ([]byte, error) {
	fid, err := fileIDFromPath(req.File.Path)
	if err != nil {
		return nil, err
	}
	length := req.Length
	if length == 0 {
		attrs, err := r.FileAttributes(ctx, req.File)
		if err != nil {
			return nil, err
		}
		length = attrs.RecordSize
	}
	return r.crsmReadRecord(ctx, fid, req.Record, length)
}

func (r *UBusSIMReader) Authenticate3G(ctx context.Context, req usimcard.AuthenticateRequest) ([]byte, error) {
	if len(req.Rand) == 0 || len(req.AUTN) == 0 {
		return nil, errors.New("authenticating USIM: rand and autn are required")
	}

	aidHex := strings.ToUpper(hex.EncodeToString(req.AID))
	if aidHex == "" {
		aidHex = defaultUSIMAIDHex
	}

	ch, err := r.openLogicalChannel(ctx, aidHex)
	if err != nil {
		return nil, fmt.Errorf("opening USIM logical channel for %s: %w", aidHex, err)
	}
	defer func() {
		closeCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if closeErr := r.closeLogicalChannel(closeCtx, ch); closeErr != nil {
			r.logger.Warn("closing USIM logical channel failed", "channel", ch, "err", closeErr)
		}
	}()

	cla, err := channelCLA(ch)
	if err != nil {
		return nil, err
	}

	// Build 3GPP TS 31.102 AUTHENTICATE (3G security context: P1=0x00, P2=0x81).
	payload := make([]byte, 0, len(req.Rand)+len(req.AUTN)+2)
	payload = append(payload, byte(len(req.Rand)))
	payload = append(payload, req.Rand...)
	payload = append(payload, byte(len(req.AUTN)))
	payload = append(payload, req.AUTN...)

	apduBytes := make([]byte, 0, 5+len(payload))
	apduBytes = append(apduBytes, cla, 0x88, 0x00, 0x81, byte(len(payload)))
	apduBytes = append(apduBytes, payload...)

	resp, sw1, sw2, err := r.transmitCGLA(ctx, ch, apduBytes)
	if err != nil {
		return nil, fmt.Errorf("sending AUTHENTICATE APDU: %w", err)
	}

	// Handle ISO 7816-4 T=0 SW1=0x6C (wrong Le) and SW1=0x61 (GET RESPONSE).
	if sw1 == 0x6C {
		withLe := append(append([]byte(nil), apduBytes...), sw2)
		resp, sw1, sw2, err = r.transmitCGLA(ctx, ch, withLe)
		if err != nil {
			return nil, fmt.Errorf("retrying AUTHENTICATE APDU with Le=%02X: %w", sw2, err)
		}
	}
	if sw1 == 0x61 {
		getResp := []byte{cla, 0xC0, 0x00, 0x00, sw2}
		resp, sw1, sw2, err = r.transmitCGLA(ctx, ch, getResp)
		if err != nil {
			return nil, fmt.Errorf("sending GET RESPONSE after AUTHENTICATE: %w", err)
		}
	}
	if sw1 != 0x90 || sw2 != 0x00 {
		return nil, fmt.Errorf("USIM AUTHENTICATE returned SW=%02X%02X", sw1, sw2)
	}
	if len(resp) == 0 {
		return nil, errors.New("USIM AUTHENTICATE returned empty response payload")
	}
	return resp, nil
}

func (r *UBusSIMReader) SMSPPDownload(_ context.Context, _ usimcard.SMSPPDownloadRequest) (usimcard.SMSPPDownloadResponse, error) {
	return usimcard.SMSPPDownloadResponse{}, errors.New("SMS-PP download is not supported over ubus AT")
}

func (r *UBusSIMReader) Close() error {
	return nil
}

func (r *UBusSIMReader) openLogicalChannel(ctx context.Context, aidHex string) (int, error) {
	lines, err := r.at.Send(ctx, fmt.Sprintf(`AT+CCHO="%s"`, aidHex))
	if err != nil {
		return 0, err
	}
	for _, line := range lines {
		line = strings.TrimSpace(line)
		upper := strings.ToUpper(line)
		if strings.HasPrefix(upper, "+CCHO:") {
			val := strings.TrimSpace(line[len("+CCHO:"):])
			ch, err := strconv.Atoi(val)
			if err == nil && ch > 0 {
				return ch, nil
			}
		} else if ch, err := strconv.Atoi(line); err == nil && ch > 0 {
			return ch, nil
		}
	}
	return 0, fmt.Errorf("AT+CCHO did not return a logical channel ID: %q", strings.Join(lines, " | "))
}

func (r *UBusSIMReader) closeLogicalChannel(ctx context.Context, ch int) error {
	_, err := r.at.Send(ctx, fmt.Sprintf("AT+CCHC=%d", ch))
	return err
}

func (r *UBusSIMReader) transmitCGLA(ctx context.Context, ch int, apdu []byte) ([]byte, byte, byte, error) {
	apduHex := strings.ToUpper(hex.EncodeToString(apdu))
	cmd := fmt.Sprintf(`AT+CGLA=%d,%d,"%s"`, ch, len(apduHex), apduHex)
	lines, err := r.at.Send(ctx, cmd)
	if err != nil {
		return nil, 0, 0, err
	}
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(strings.ToUpper(line), "+CGLA:") {
			continue
		}
		rest := strings.TrimSpace(line[len("+CGLA:"):])
		_, respField, ok := strings.Cut(rest, ",")
		if !ok {
			continue
		}
		respHex := strings.Trim(strings.TrimSpace(respField), `"`)
		raw, err := hex.DecodeString(respHex)
		if err != nil {
			return nil, 0, 0, fmt.Errorf("decoding +CGLA hex response: %w", err)
		}
		if len(raw) < 2 {
			return nil, 0, 0, fmt.Errorf("+CGLA response too short (%d bytes)", len(raw))
		}
		sw1 := raw[len(raw)-2]
		sw2 := raw[len(raw)-1]
		return raw[:len(raw)-2], sw1, sw2, nil
	}
	return nil, 0, 0, fmt.Errorf("AT+CGLA returned no +CGLA line: %q", strings.Join(lines, " | "))
}

func channelCLA(ch int) (byte, error) {
	switch {
	case ch >= 1 && ch <= 3:
		return byte(ch), nil
	case ch >= 4 && ch <= 19:
		return 0x40 | byte(ch-4), nil
	default:
		return 0, fmt.Errorf("unsupported ISO 7816 logical channel %d", ch)
	}
}

func (r *UBusSIMReader) crsmGetResponse(ctx context.Context, fid uint16) (usimcard.FileAttributes, error) {
	data, sw1, sw2, err := r.sendCRSM(ctx, fmt.Sprintf("AT+CRSM=%d,%d", crsmGetResponse, fid))
	if err != nil {
		return usimcard.FileAttributes{}, err
	}
	if sw1 != 0x90 || sw2 != 0x00 {
		return usimcard.FileAttributes{}, fmt.Errorf("AT+CRSM GET RESPONSE for %04X returned SW=%02X%02X", fid, sw1, sw2)
	}
	if len(data) == 0 {
		return usimcard.FileAttributes{}, fmt.Errorf("AT+CRSM GET RESPONSE for %04X returned empty FCI", fid)
	}

	// USIM 3G FCP/FCI TLV starts with tag 0x62.
	if data[0] == 0x62 {
		var fci simfile.FCI
		if err := fci.UnmarshalBinary(data); err != nil {
			return usimcard.FileAttributes{}, fmt.Errorf("parsing FCI for %04X: %w", fid, err)
		}
		return usimcard.FileAttributes{
			FileStructure: fci.FileStructure,
			FileType:      fci.FileType,
			RecordSize:    fci.RecordSize,
			RecordCount:   uint16(fci.RecordCount),
			FileSize:      fci.FileSize,
		}, nil
	}

	// Legacy GSM 11.11 15-byte GET RESPONSE header fallback.
	if len(data) >= 15 {
		fileSize := binary.BigEndian.Uint16(data[2:4])
		switch data[13] {
		case 0x00:
			return usimcard.FileAttributes{
				FileStructure: simfile.StructureTransparent,
				FileType:      simfile.FileTypeWorkingEF,
				FileSize:      fileSize,
			}, nil
		case 0x01:
			recLen := uint16(data[14])
			var recCount uint16
			if recLen > 0 {
				recCount = fileSize / recLen
			}
			return usimcard.FileAttributes{
				FileStructure: simfile.StructureLinearFixed,
				FileType:      simfile.FileTypeWorkingEF,
				RecordSize:    recLen,
				RecordCount:   recCount,
				FileSize:      fileSize,
			}, nil
		}
	}

	return usimcard.FileAttributes{}, fmt.Errorf("unrecognized FCI format for %04X: %X", fid, data)
}

func (r *UBusSIMReader) crsmReadBinary(ctx context.Context, fid, offset, length uint16) ([]byte, error) {
	out := make([]byte, 0, length)
	remaining := length
	curOffset := offset
	for remaining > 0 {
		chunk := remaining
		if chunk > 255 {
			chunk = 255
		}
		p1 := curOffset >> 8
		p2 := curOffset & 0xFF
		data, sw1, sw2, err := r.sendCRSM(ctx, fmt.Sprintf("AT+CRSM=%d,%d,%d,%d,%d", crsmReadBinary, fid, p1, p2, chunk))
		if err != nil {
			return nil, err
		}
		if sw1 != 0x90 || sw2 != 0x00 {
			return nil, fmt.Errorf("AT+CRSM READ BINARY for %04X returned SW=%02X%02X", fid, sw1, sw2)
		}
		out = append(out, data...)
		curOffset += chunk
		remaining -= chunk
	}
	return out, nil
}

func (r *UBusSIMReader) crsmReadRecord(ctx context.Context, fid, record, length uint16) ([]byte, error) {
	data, sw1, sw2, err := r.sendCRSM(ctx, fmt.Sprintf("AT+CRSM=%d,%d,%d,4,%d", crsmReadRecord, fid, record, length))
	if err != nil {
		return nil, err
	}
	if sw1 != 0x90 || sw2 != 0x00 {
		return nil, fmt.Errorf("AT+CRSM READ RECORD for %04X record %d returned SW=%02X%02X", fid, record, sw1, sw2)
	}
	return data, nil
}

func (r *UBusSIMReader) sendCRSM(ctx context.Context, cmd string) ([]byte, byte, byte, error) {
	lines, err := r.at.Send(ctx, cmd)
	if err != nil {
		return nil, 0, 0, err
	}
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(strings.ToUpper(line), "+CRSM:") {
			continue
		}
		rest := strings.TrimSpace(line[len("+CRSM:"):])
		parts := splitCSVRespectingQuotes(rest)
		if len(parts) < 2 {
			continue
		}
		sw1, err1 := strconv.Atoi(strings.TrimSpace(parts[0]))
		sw2, err2 := strconv.Atoi(strings.TrimSpace(parts[1]))
		if err1 != nil || err2 != nil {
			continue
		}
		var data []byte
		if len(parts) >= 3 {
			hexStr := strings.Trim(strings.TrimSpace(parts[2]), `"`)
			if hexStr != "" {
				data, err = hex.DecodeString(hexStr)
				if err != nil {
					return nil, 0, 0, fmt.Errorf("decoding +CRSM hex payload: %w", err)
				}
			}
		}
		return data, byte(sw1), byte(sw2), nil
	}
	return nil, 0, 0, fmt.Errorf("%s returned no +CRSM line: %q", cmd, strings.Join(lines, " | "))
}

func (r *UBusSIMReader) syntheticTransparent(ctx context.Context, fid uint16) ([]byte, error) {
	switch fid {
	case efICCIDID:
		iccid, err := r.at.QueryICCID(ctx)
		if err != nil {
			return nil, err
		}
		return simfile.ICCID(iccid).MarshalBinary()
	case efIMSIID:
		imsi, err := r.at.QueryIMSI(ctx)
		if err != nil {
			return nil, err
		}
		return simfile.IMSI{Digits: imsi}.MarshalBinary()
	case efADID:
		// Default 2-digit MNC length (China Mobile 460-00).
		return []byte{0x00, 0x00, 0x00, 0x02}, nil
	default:
		return nil, fmt.Errorf("no synthetic fallback for file %04X", fid)
	}
}

func fileIDFromPath(path []byte) (uint16, error) {
	if len(path) < 2 {
		return 0, fmt.Errorf("invalid SIM file path %X", path)
	}
	return binary.BigEndian.Uint16(path[len(path)-2:]), nil
}
