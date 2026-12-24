import { f50 } from "@/lib/ubus";

export type CaptureMode = "transparent" | "explicit" | "both";
export type CaptureFlowState = "pending" | "done" | "error";

export interface CaptureStatus {
  enabled: boolean;
  running: boolean;
  mode: CaptureMode;
  transparent_port: number;
  explicit_port: number;
  mitm_https: boolean;
  block_quic: boolean;
  use_proxy: boolean;
  /** Runtime upstream selection. Older daemons only report the use_proxy preference. */
  proxy_chained?: boolean;
  target_macs: string[];
  ports: number[];
  host_filter: string;
  max_flows: number;
  flow_count: number;
  total_captured: number;
  ca_ready: boolean;
  ca_fingerprint: string;
  engine_version: string;
  error: string;
}

export interface CaptureConfigPatch {
  mode?: CaptureMode;
  explicit_port?: number;
  mitm_https?: boolean;
  block_quic?: boolean;
  use_proxy?: boolean;
  /** Comma-separated MAC addresses; empty string captures all LAN devices. */
  target_macs?: string;
  /** Comma-separated TCP ports, e.g. "80,443". */
  ports?: string;
  host_filter?: string;
  max_flows?: number;
}

export interface CaptureFlowSummary {
  id: number;
  seq: number;
  started_at: number;
  duration_ms: number;
  client_ip: string;
  scheme: string;
  method: string;
  host: string;
  port: number;
  path: string;
  url: string;
  protocol: string;
  status: number;
  content_type: string;
  req_size: number;
  res_size: number;
  state: CaptureFlowState;
  error: string;
}

export interface CaptureFlowDetail extends CaptureFlowSummary {
  req_headers: [string, string][];
  res_headers: [string, string][];
  req_body_b64: string;
  req_body_truncated: boolean;
  res_body_b64: string;
  res_body_truncated: boolean;
  res_body_decoded: boolean;
  tls_sni: string;
  tls_alpn: string;
}

export interface CaptureFlowsPage {
  seq: number;
  reset_epoch: number;
  total_captured: number;
  flows: CaptureFlowSummary[];
}

export interface CaptureCaInfo {
  cert_pem: string;
  fingerprint_sha256: string;
  subject: string;
  not_after: string;
}

const OBJ = "f50.capture";

export const captureKeys = {
  status: [OBJ, "status"] as const,
  ca: [OBJ, "ca_get"] as const,
};

export const captureStatus = () => f50<CaptureStatus>(OBJ, "status");

export const captureConfigSet = (patch: CaptureConfigPatch) =>
  f50<CaptureStatus>(OBJ, "config_set", { ...patch });

export const captureStart = () => f50<CaptureStatus>(OBJ, "start");

export const captureStop = () => f50<CaptureStatus>(OBJ, "stop");

export const captureFlows = (
  since: number,
  limit = 200,
  waitMs = 10_000,
  signal?: AbortSignal,
) =>
  f50<CaptureFlowsPage>(
    OBJ,
    "flows",
    { since, limit, wait_ms: waitMs },
    { signal },
  );

export const captureFlowGet = (id: number) =>
  f50<CaptureFlowDetail>(OBJ, "flow_get", { id });

export const captureFlowsClear = () =>
  f50<Record<string, never>>(OBJ, "flows_clear");

export const captureFlowReplay = (id: number) =>
  f50<CaptureFlowSummary>(OBJ, "flow_replay", { id });

export const captureCaGet = () => f50<CaptureCaInfo>(OBJ, "ca_get");

export const captureCaRegenerate = () =>
  f50<CaptureCaInfo>(OBJ, "ca_regenerate");
