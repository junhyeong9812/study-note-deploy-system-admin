/** 알림 서버의 설정 클라이언트(순수 — 설정 · 비밀값을 읽지 않는다. 기준 주소 · 설정용 비밀값은 부르는 쪽이 준다). 알림 서버의 두 경로만 쓴다(명세 ⑦ A2 · 7-1).
 *
 * - readSettings(): GET <base>/settings · 머리글 X-Alert-Settings-Secret — getUpstream(5초 · redirect:"manual" · no-store · 호출자 · 요청 ID) 그대로.
 *   2xx 가 아닌 상태는 failureForHttpStatus, 봉투 `{success:true,data:{…}}` 가 아니면 unparseable. 봉투 안은 칸마다 읽는다 —
 *   모르는 칸은 옮기지 않고, 아는 칸이 빠지거나 꼴이 다르면 그 칸만 null(화면이 "알 수 없음").
 * - testSend(requestedBy): POST <base>/settings/test-send 한 번(다시 보내지 않는다) · 본문 {"requested_by"} · 기한 ALERT_TEST_SEND_TIMEOUT_MILLISECONDS(본문까지).
 *   결과: sent(채널마다 — 알림 서버가 준 차례 · 가린 사유 그대로) · too_soon(429 — 남은 초) · unauthorized(401) ·
 *   unreachable(연결을 맺지 못함 — 보내지 않았다) · unknown(기한 넘김 · 보낸 뒤 끊김 · cause 없는 실패 · 5xx · 2xx 인데 꼴이 틀림 — 보냈을 수도 있다) ·
 *   unexpected(그 밖의 4xx · 3xx — 상태만). 실패의 결과에 알림 서버의 원문 · 주소 · 비밀값이 없다.
 * - 두 호출 모두 요청을 만들 수 없으면(비밀값에 머리글로 실을 수 없는 글자 · 기준 주소에 계정 정보) 부르지 않고 설정 없음
 *   (읽기 not_configured · 시험 발송 kind not_configured — 아무것도 나가지 않았다).
 * 알림 서버는 우리 서비스라 두 호출 모두 `X-Caller-Service: admin` 과 그 요청의 `X-Request-Id` 를 싣는다. `X-Alert-Secret`(ALERT_SECRET)은 싣지 않는다. */
import type { FetchLike, TimeoutSignalFactory } from "@/features/auth/lib/types";
import { isConnectFailure } from "@/features/deploy-redeploy/lib/redeploy-accept-client";
import { withCallerService } from "@/shared/lib/caller-service";
import { withRequestId } from "@/shared/lib/request-scope";
import { envelopeData, getUpstream, isNonNegativeInteger, isRecord, upstreamUrl } from "@/shared/lib/upstream-fetch";
import { failureForHttpStatus, upstreamFailure, type UpstreamResult } from "@/shared/lib/upstream-result";

export const ALERT_SETTINGS_SECRET_HEADER = "X-Alert-Settings-Secret";
export const ALERT_SETTINGS_PATH = "/settings";
export const ALERT_TEST_SEND_PATH = "/settings/test-send";
/** 시험 발송의 기한(본문까지) — 채널 셋을 차례로 보내는 동안 기다린다. 어드민 nginx 의 proxy_read_timeout 30초보다 짧게. 다른 호출은 5초 그대로. */
export const ALERT_TEST_SEND_TIMEOUT_MILLISECONDS = 28_000;

/** 감시 대상 한 줄 — 칸마다 글이 아니면 null. address 는 알림 서버가 가린 꼴(`${MONITOR_*_URL}/경로`). */
export interface AlertMonitor {
  name: string | null;
  expect: string | null;
  address: string | null;
}

export interface AlertChannel {
  kind: string | null;
  configured: boolean | null;
  /** 보내는 차례(설정 안 된 채널은 null) */
  order: number | null;
}

export interface AlertRules {
  failureThreshold: number | null;
  remindEverySeconds: number | null;
  eventSuppressSeconds: number | null;
  roundIntervalSeconds: number | null;
  summaryCron: string | null;
  summaryZone: string | null;
}

/** GET /settings 의 data — 목록 칸이 목록이 아니면 null, 규칙은 칸마다 null. */
export interface AlertSettings {
  monitors: AlertMonitor[] | null;
  channels: AlertChannel[] | null;
  rules: AlertRules;
  /** 이 자리가 감시를 맡고 있는가 */
  active: boolean | null;
}

export interface AlertTestSendOutcome {
  channel: string;
  delivered: boolean;
  /** 알림 서버가 가린 사유(성공이면 null) */
  reason: string | null;
}

export type AlertTestSendResult =
  | { kind: "sent"; results: AlertTestSendOutcome[] }
  | { kind: "too_soon"; retryAfterSeconds: number | null }
  | { kind: "not_configured" }
  | { kind: "unauthorized" }
  | { kind: "unreachable" }
  | { kind: "unknown"; status?: number }
  | { kind: "unexpected"; status: number };

export interface AlertSettingsClientOptions {
  baseUrl: string;
  settingsSecret: string;
  fetch: FetchLike;
  timeoutSignal?: TimeoutSignalFactory;
}

export interface AlertSettingsClient {
  readSettings(): Promise<UpstreamResult<AlertSettings>>;
  testSend(requestedBy: string): Promise<AlertTestSendResult>;
}

function defaultTimeoutSignal(milliseconds: number): AbortSignal {
  return AbortSignal.timeout(milliseconds);
}

/** 이 주소 · 머리글로 요청을 만들 수 있는가 — 머리글 값의 글자 · 주소의 계정 정보는 fetch 가 보내기 전에 거절한다(그 예외를 "보냈을 수도"와 섞지 않게 미리 본다). */
export function canBuildRequest(url: string, headers: Record<string, string>): boolean {
  try {
    new Request(url, { headers });
    return true;
  } catch {
    return false;
  }
}

// ---- 꼴 읽기 ----

function textOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function integerOrNull(value: unknown): number | null {
  return isNonNegativeInteger(value) ? value : null;
}

function monitorOf(value: unknown): AlertMonitor {
  const row = isRecord(value) ? value : {};
  return { name: textOrNull(row.name), expect: textOrNull(row.expect), address: textOrNull(row.address) };
}

function channelOf(value: unknown): AlertChannel {
  const row = isRecord(value) ? value : {};
  return { kind: textOrNull(row.kind), configured: typeof row.configured === "boolean" ? row.configured : null, order: integerOrNull(row.order) };
}

function rulesOf(value: unknown): AlertRules {
  const rules = isRecord(value) ? value : {};
  return {
    failureThreshold: integerOrNull(rules.failure_threshold), remindEverySeconds: integerOrNull(rules.remind_every_seconds),
    eventSuppressSeconds: integerOrNull(rules.event_suppress_seconds), roundIntervalSeconds: integerOrNull(rules.round_interval_seconds),
    summaryCron: textOrNull(rules.summary_cron), summaryZone: textOrNull(rules.summary_zone),
  };
}

function settingsOf(data: Record<string, unknown>): AlertSettings {
  return {
    monitors: Array.isArray(data.monitors) ? data.monitors.map(monitorOf) : null,
    channels: Array.isArray(data.channels) ? data.channels.map(channelOf) : null,
    rules: rulesOf(data.rules),
    active: typeof data.active === "boolean" ? data.active : null,
  };
}

function outcomeOf(value: unknown): AlertTestSendOutcome | null {
  if (!isRecord(value) || typeof value.channel !== "string" || typeof value.delivered !== "boolean") return null;
  if (value.reason !== null && typeof value.reason !== "string") return null;
  return { channel: value.channel, delivered: value.delivered, reason: value.reason };
}

/** 429 의 남은 초 — 본문의 error.retry_after_seconds, 없으면 Retry-After 머리글(초). 둘 다 없으면 null. */
function retryAfterOf(json: unknown, headers: Headers): number | null {
  const fromBody = isRecord(json) && isRecord(json.error) ? json.error.retry_after_seconds : undefined;
  if (isNonNegativeInteger(fromBody)) return fromBody;
  const header = headers.get("retry-after");
  return header !== null && /^\d{1,6}$/.test(header) ? Number(header) : null;
}

function testSendResultFor(status: number, json: unknown, headers: Headers): AlertTestSendResult {
  if (status === 200) {
    const data = isRecord(json) && json.success === true && isRecord(json.data) ? json.data : null;
    const outcomes = data !== null && Array.isArray(data.results) ? data.results.map(outcomeOf) : null;
    return outcomes === null || outcomes.some((outcome) => outcome === null)
      ? { kind: "unknown" } : { kind: "sent", results: outcomes as AlertTestSendOutcome[] };
  }
  if (status >= 200 && status < 300) return { kind: "unknown" };
  // 5xx 는 보냈는지 모른다 — 채널에 보낸 뒤에 오류로 답할 수 있다. "보내지 않음"은 연결을 맺지 못했을 때만.
  if (status >= 500) return { kind: "unknown", status };
  if (status === 429) return { kind: "too_soon", retryAfterSeconds: retryAfterOf(json, headers) };
  if (status === 401) return { kind: "unauthorized" };
  return { kind: "unexpected", status };   // 그 밖의 4xx · 3xx
}

export function createAlertSettingsClient(options: AlertSettingsClientOptions): AlertSettingsClient {
  const settingsHeaders = { [ALERT_SETTINGS_SECRET_HEADER]: options.settingsSecret };
  return {
    async readSettings() {
      const url = upstreamUrl(options.baseUrl, ALERT_SETTINGS_PATH);
      if (!canBuildRequest(url, settingsHeaders)) return upstreamFailure("not_configured");
      const response = await getUpstream(url, {
        fetch: options.fetch, timeoutSignal: options.timeoutSignal, headers: settingsHeaders,
      });
      if (!response.ok) return response;
      if (response.status !== 200) return failureForHttpStatus(response.status);
      const data = envelopeData(response);
      return data === undefined ? upstreamFailure("unparseable") : { ok: true, value: settingsOf(data) };
    },
    async testSend(requestedBy) {
      const url = upstreamUrl(options.baseUrl, ALERT_TEST_SEND_PATH);
      if (!canBuildRequest(url, settingsHeaders)) return { kind: "not_configured" };
      const headers = withRequestId(withCallerService({ Accept: "application/json", "Content-Type": "application/json", ...settingsHeaders }));
      const signal = (options.timeoutSignal ?? defaultTimeoutSignal)(ALERT_TEST_SEND_TIMEOUT_MILLISECONDS);
      let response: Response;
      try {
        response = await options.fetch(url, {
          method: "POST",
          headers,
          body: JSON.stringify({ requested_by: requestedBy }),
          signal,
          redirect: "manual",
          cache: "no-store",
        });
      } catch (error) {
        return isConnectFailure(error, signal) ? { kind: "unreachable" } : { kind: "unknown" };
      }
      let json: unknown = null;
      try {
        const text = await response.text();
        try { json = JSON.parse(text) as unknown; } catch { json = null; }
      } catch {
        // 상태는 받았다. 2xx 는 본문이 있어야 채널마다의 결과를 알 수 있어 모름, 그 밖은 상태로 가른다(5xx 는 모름)
        if (response.status >= 200 && response.status < 300) return { kind: "unknown" };
      }
      return testSendResultFor(response.status, json, response.headers);
    },
  };
}
