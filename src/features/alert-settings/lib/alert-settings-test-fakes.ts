/** 테스트 전용 — 가짜 알림 서버의 설정 두 경로(study-note-deploy-system-alert 의 settings/SettingsController.kt · TestSend.kt 계약 그대로 — 7-1).
 * 주소는 upstream-test-fakes 의 FAKE_ALERT_URL(문서용 도메인), 비밀값은 명백한 가짜. 받은 요청을 남기고, 경로마다 override 로 답을 바꿔 끼운다.
 * - GET /settings · POST /settings/test-send: 머리글 X-Alert-Settings-Secret 이 맞아야 한다(아니면 401 `{success:false,error:{code:"unauthorized"}}` — 틀림 · 없음 같은 본문).
 * - GET /settings: 200 `{success:true,data:{monitors,channels,rules,active}}`.
 * - POST /settings/test-send: 본문 `{"requested_by":"…"}` — 앞뒤 빈칸을 뗀 뒤 1~200 코드포인트가 아니면 422 invalid_request/requested_by.
 *   받으면 200 `{success:true,data:{results:[{channel,delivered,reason}],rate_limit:{interval_seconds,scope}}}`. */
import { vi } from "vitest";
import { FORBIDDEN_IN_RESULTS, UPSTREAM_RAW_MARKER, jsonBody, type RoutedFetchHandler } from "@/shared/lib/upstream-test-fakes";

export const FAKE_ALERT_SETTINGS_SECRET = "fake-alert-settings-secret-marker-s47";
export const ALERT_SETTINGS_HEADER = "x-alert-settings-secret";

/** 결과 · 화면 · 로그 어디에도 나오면 안 되는 글자(기존 목록 + 설정용 비밀값 · 머리글 이름). */
export const ALERT_SETTINGS_FORBIDDEN_IN_RESULTS: readonly string[] = [
  ...FORBIDDEN_IN_RESULTS, FAKE_ALERT_SETTINGS_SECRET, "X-Alert-Settings-Secret", ALERT_SETTINGS_HEADER, UPSTREAM_RAW_MARKER,
];

export interface AlertMonitorRow { name: unknown; expect: unknown; address: unknown }
export interface AlertChannelRow { kind: unknown; configured: unknown; order: unknown }

/** GET /settings 의 data — 감시 대상 둘 · 채널 셋(디스코드 1 · 슬랙 2 · 메일 설정 안 됨) · 규칙 · 이 자리가 감시를 맡음. */
export function alertSettingsData(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    monitors: [
      { name: "backend", expect: "status", address: "${MONITOR_BACKEND_URL}/actuator/health" },
      { name: "backend-deps", expect: "components", address: "${MONITOR_BACKEND_URL}/api/health/dependencies" },
    ],
    channels: [
      { kind: "discord", configured: true, order: 1 },
      { kind: "slack", configured: true, order: 2 },
      { kind: "mail", configured: false, order: null },
    ],
    rules: {
      failure_threshold: 3, remind_every_seconds: 3600, event_suppress_seconds: 600, round_interval_seconds: 30,
      summary_cron: "0 0 9 * * *", summary_zone: "Asia/Seoul",
    },
    active: true,
    ...overrides,
  };
}

export interface AlertTestSendOutcome { channel: string; delivered: boolean; reason: string | null }

/** 시험 발송의 기본 결과 — 디스코드 성공 · 슬랙 실패(status 503). */
export function defaultTestSendOutcomes(): AlertTestSendOutcome[] {
  return [
    { channel: "discord", delivered: true, reason: null },
    { channel: "slack", delivered: false, reason: "status 503" },
  ];
}

function failure(status: number, code: string, extra: Record<string, unknown> = {}): Response {
  return jsonBody({ success: false, error: { code, ...extra } }, status);
}

/** 알림 서버의 requestedByIn 과 같은 검사 — 받으면 null, 아니면 422. */
function requestedByRejection(body: unknown): Response | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return failure(422, "invalid_request", { detail: "requested_by" });
  const value = (body as Record<string, unknown>).requested_by;
  if (typeof value !== "string") return failure(422, "invalid_request", { detail: "requested_by" });
  const trimmed = value.trim();
  if (trimmed.length === 0 || [...trimmed].length > 200) return failure(422, "invalid_request", { detail: "requested_by" });
  return null;
}

export type AlertSettingsRouteKey = "GET /settings" | "POST /settings/test-send";

export interface FakeAlertSettingsServer {
  fetch: ReturnType<typeof vi.fn<(input: string, init?: RequestInit) => Promise<Response>>>;
  /** GET /settings 의 data */
  settingsData: Record<string, unknown>;
  /** POST /settings/test-send 의 결과 */
  outcomes: AlertTestSendOutcome[];
  /** "METHOD /path" → 답(정상 처리 대신 — 인증 검사도 건너뛴다). */
  override: Partial<Record<AlertSettingsRouteKey, RoutedFetchHandler>>;
  /** 받은 요청 — 메서드 · 경로 · 머리글 · 본문(JSON 이면 해석한 값) · init(신호 · redirect 를 볼 때). */
  requests: { method: string; path: string; url: URL; headers: Headers; body: unknown; init: RequestInit }[];
  calls: (method: string, path: string) => FakeAlertSettingsServer["requests"];
}

export function createFakeAlertSettingsServer(): FakeAlertSettingsServer {
  const server: FakeAlertSettingsServer = {
    fetch: vi.fn(),
    settingsData: alertSettingsData(),
    outcomes: defaultTestSendOutcomes(),
    override: {},
    requests: [],
    calls: (method, path) => server.requests.filter((request) => request.method === method && request.path === path),
  };
  server.fetch.mockImplementation(async (input: string, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = (init.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers ?? {});
    let body: unknown = null;
    if (typeof init.body === "string") {
      try { body = JSON.parse(init.body); } catch { body = init.body; }
    }
    server.requests.push({ method, path: url.pathname, url, headers, body, init });
    const key = `${method} ${url.pathname}` as AlertSettingsRouteKey;
    const override = server.override[key];
    if (override !== undefined) return override(url, init);
    if (key !== "GET /settings" && key !== "POST /settings/test-send") return failure(404, "not_found");
    if (headers.get(ALERT_SETTINGS_HEADER) !== FAKE_ALERT_SETTINGS_SECRET) return failure(401, "unauthorized");
    if (key === "GET /settings") return jsonBody({ success: true, data: structuredClone(server.settingsData) });
    const rejection = requestedByRejection(body);
    if (rejection !== null) return rejection;
    return jsonBody({ success: true, data: { results: structuredClone(server.outcomes), rate_limit: { interval_seconds: 30, scope: "all_slots" } } });
  });
  return server;
}

/** 알림 서버의 429 — 시험 발송 간격 안(Retry-After 머리글 · 본문의 남은 초). */
export function tooSoonResponse(retryAfterSeconds: number): Response {
  return new Response(JSON.stringify({
    success: false, error: { code: "too_soon", retry_after_seconds: retryAfterSeconds },
    data: { rate_limit: { interval_seconds: 30, scope: "all_slots" } },
  }), { status: 429, headers: { "Content-Type": "application/json", "Retry-After": String(retryAfterSeconds) } });
}
