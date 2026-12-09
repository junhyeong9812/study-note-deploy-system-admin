/** 알림 서버의 설정 클라이언트(A2 계약 — 알림 서버의 7-1 두 경로 GET /settings · POST /settings/test-send 만 쓴다).
 * - 머리글: X-Alert-Settings-Secret(설정용 비밀값 — ALERT_SECRET 의 X-Alert-Secret 은 싣지 않는다) · 우리 서비스라 X-Caller-Service: admin · 그 요청의 X-Request-Id.
 * - 기한: 읽기는 다른 호출과 같은 5초, 시험 발송만 28초(어드민 nginx 30초보다 짧게).
 * - 읽기의 꼴: 모르는 칸은 무시 · 아는 칸이 빠지거나 꼴이 다르면 그 칸만 null(화면이 "알 수 없음") · 봉투 자체가 틀리면 unparseable.
 * - 시험 발송의 결과: 보냄(채널마다) · 너무 잦음(429 의 남은 초) · 비밀값 거절(401) · 닿지 않음(연결을 맺지 못함 — 보내지 않았다) · 모름(기한 넘김 · 보낸 뒤 끊김 · 5xx —
 *   보냈을 수도 있다) · 그 밖. 다시 보내지 않는다. 실패의 결과에 알림 서버의 원문 · 주소 · 비밀값이 없다. */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ALERT_SETTINGS_PATH, ALERT_SETTINGS_SECRET_HEADER, ALERT_TEST_SEND_PATH, ALERT_TEST_SEND_TIMEOUT_MILLISECONDS, createAlertSettingsClient,
} from "@/features/alert-settings/lib/alert-settings-client";
import {
  ALERT_SETTINGS_FORBIDDEN_IN_RESULTS, ALERT_SETTINGS_HEADER, FAKE_ALERT_SETTINGS_SECRET, alertSettingsData, createFakeAlertSettingsServer,
  tooSoonResponse, type FakeAlertSettingsServer,
} from "@/features/alert-settings/lib/alert-settings-test-fakes";
import { bodyCutResponse, fetchFailureWithoutCause, undiciFetchFailure } from "@/features/deploy-redeploy/lib/redeploy-test-fakes";
import { runWithRequestId } from "@/shared/lib/request-scope";
import { UPSTREAM_TIMEOUT_MILLISECONDS } from "@/shared/lib/upstream-result";
import {
  FAKE_ALERT_URL, createTimerTimeoutSignal, expectFailure, expectNoForbiddenText, hangUntilAborted, jsonBody, leakyErrorBody, leakyNetworkError,
  okValue, textResponse, track,
} from "@/shared/lib/upstream-test-fakes";

const REQUESTED_BY = "admin:fake-admin-id-zq";

function clientFor(server: FakeAlertSettingsServer, timeoutSignal?: (milliseconds: number) => AbortSignal) {
  return createAlertSettingsClient({
    baseUrl: `${FAKE_ALERT_URL}/`, settingsSecret: FAKE_ALERT_SETTINGS_SECRET, fetch: (input, init) => server.fetch(input, init), timeoutSignal,
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("상수 — 경로 · 머리글 · 기한", () => {
  it("경로는 7-1 의 둘 · 머리글 이름 X-Alert-Settings-Secret · 시험 발송 기한 28초(다른 호출의 5초는 그대로)", () => {
    expect(ALERT_SETTINGS_PATH).toBe("/settings");
    expect(ALERT_TEST_SEND_PATH).toBe("/settings/test-send");
    expect(ALERT_SETTINGS_SECRET_HEADER).toBe("X-Alert-Settings-Secret");
    expect(ALERT_TEST_SEND_TIMEOUT_MILLISECONDS).toBe(28_000);
    expect(ALERT_TEST_SEND_TIMEOUT_MILLISECONDS).toBeLessThan(30_000);   // 어드민 nginx 의 proxy_read_timeout 30s 보다 짧게
    expect(UPSTREAM_TIMEOUT_MILLISECONDS).toBe(5_000);
  });
});

describe("readSettings — GET /settings", () => {
  it("설정용 비밀값을 X-Alert-Settings-Secret 로만 · GET · 본문 없음 · X-Alert-Secret 은 싣지 않는다 · 리다이렉트를 따라가지 않는다", async () => {
    const server = createFakeAlertSettingsServer();
    okValue(await clientFor(server).readSettings());
    expect(server.requests).toHaveLength(1);
    const [request] = server.calls("GET", "/settings");
    expect(request.url.toString()).toBe(`${FAKE_ALERT_URL}/settings`);
    expect(request.headers.get(ALERT_SETTINGS_HEADER)).toBe(FAKE_ALERT_SETTINGS_SECRET);
    expect(request.headers.get("x-alert-secret")).toBeNull();
    expect(request.body).toBeNull();
    expect(request.init.redirect).toBe("manual");
    expect(request.url.search).toBe("");
  });

  it("우리 서비스 — X-Caller-Service: admin 하나 · 그 요청의 X-Request-Id 하나", async () => {
    const server = createFakeAlertSettingsServer();
    await runWithRequestId("alert_settings_trace_01", () => clientFor(server).readSettings());
    const [request] = server.requests;
    expect(request.headers.get("x-caller-service")).toBe("admin");
    expect(request.headers.get("x-request-id")).toBe("alert_settings_trace_01");
  });

  it("정상 — 감시 대상(이름 · 정상의 기준 · 가린 주소) · 채널 셋(종류 · 설정됨 · 순서) · 규칙 · 이 자리가 감시를 맡는가를 그대로 옮긴다", async () => {
    const server = createFakeAlertSettingsServer();
    expect(okValue(await clientFor(server).readSettings())).toEqual({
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
        failureThreshold: 3, remindEverySeconds: 3600, eventSuppressSeconds: 600, roundIntervalSeconds: 30,
        summaryCron: "0 0 9 * * *", summaryZone: "Asia/Seoul",
      },
      active: true,
    });
  });

  it("응답에 모르는 칸이 있어도 그대로 읽는다(모르는 칸은 결과에 옮기지 않는다 — A1 이 칸을 더해도 깨지지 않게)", async () => {
    const server = createFakeAlertSettingsServer();
    server.settingsData = {
      ...alertSettingsData(), revision: 7, emergency: false, address_variables: ["MONITOR_BACKEND_URL"],
      rules: { ...(alertSettingsData().rules as Record<string, unknown>), brand_new_rule: "unknown-field-marker-u19" },
    };
    const settings = okValue(await clientFor(server).readSettings());
    expect(settings.monitors).toHaveLength(2);
    expect(settings.rules.failureThreshold).toBe(3);
    expect(JSON.stringify(settings)).not.toContain("unknown-field-marker-u19");
    expect(settings).not.toHaveProperty("revision");
  });

  it.each([
    ["규칙의 한 칸이 빠짐(remind_every_seconds)", { rules: { failure_threshold: 3, event_suppress_seconds: 600, round_interval_seconds: 30, summary_cron: "0 0 9 * * *", summary_zone: "Asia/Seoul" } },
      (settings: Record<string, any>) => { expect(settings.rules.remindEverySeconds).toBeNull(); expect(settings.rules.failureThreshold).toBe(3); expect(settings.rules.summaryZone).toBe("Asia/Seoul"); }],
    ["규칙의 한 칸이 글(failure_threshold: \"3\")", { rules: { ...(alertSettingsData().rules as object), failure_threshold: "3" } },
      (settings: Record<string, any>) => { expect(settings.rules.failureThreshold).toBeNull(); expect(settings.rules.remindEverySeconds).toBe(3600); }],
    ["알림 서버가 바퀴 간격을 읽지 못함(round_interval_seconds: null)", { rules: { ...(alertSettingsData().rules as object), round_interval_seconds: null } },
      (settings: Record<string, any>) => { expect(settings.rules.roundIntervalSeconds).toBeNull(); expect(settings.rules.eventSuppressSeconds).toBe(600); }],
    ["감시 대상이 목록이 아님", { monitors: "not-a-list" },
      (settings: Record<string, any>) => { expect(settings.monitors).toBeNull(); expect(settings.channels).toHaveLength(3); }],
    ["감시 대상 한 줄의 주소가 빠짐", { monitors: [{ name: "backend", expect: "status" }] },
      (settings: Record<string, any>) => { expect(settings.monitors).toEqual([{ name: "backend", expect: "status", address: null }]); }],
    ["채널이 빠짐", { channels: undefined },
      (settings: Record<string, any>) => { expect(settings.channels).toBeNull(); expect(settings.monitors).toHaveLength(2); }],
    ["active 가 글", { active: "yes" },
      (settings: Record<string, any>) => { expect(settings.active).toBeNull(); expect(settings.rules.failureThreshold).toBe(3); }],
    ["rules 가 묶음이 아님", { rules: [] },
      (settings: Record<string, any>) => {
        expect(settings.rules).toEqual({ failureThreshold: null, remindEverySeconds: null, eventSuppressSeconds: null, roundIntervalSeconds: null, summaryCron: null, summaryZone: null });
        expect(settings.monitors).toHaveLength(2);
      }],
  ] as [string, Record<string, unknown>, (settings: Record<string, any>) => void][])("아는 칸이 빠지거나 꼴이 다르면 그 칸만 null — %s", async (_label, overrides, check) => {
    const server = createFakeAlertSettingsServer();
    server.settingsData = alertSettingsData(overrides);
    check(okValue(await clientFor(server).readSettings()) as unknown as Record<string, any>);
  });

  const failures: [string, () => Response | Promise<Response>, string, number | undefined][] = [
    ["401(비밀값이 다름)", () => jsonBody({ success: false, error: { code: "unauthorized" } }, 401), "unauthorized", 401],
    ["503", () => textResponse(leakyErrorBody(), 503), "unavailable", 503],
    ["500", () => textResponse(leakyErrorBody(), 500), "bad_status", 500],
    ["302(따라가지 않는다)", () => new Response(null, { status: 302, headers: { Location: "http://elsewhere.example.test/" } }), "bad_status", 302],
    ["연결 실패", () => Promise.reject(leakyNetworkError()), "unreachable", undefined],
    ["200 인데 JSON 이 아님", () => textResponse(`<html>${"x"}</html>`, 200, "text/html"), "unparseable", undefined],
    ["200 인데 봉투가 아님", () => jsonBody({ monitors: [] }), "unparseable", undefined],
    ["200 인데 data 가 묶음이 아님", () => jsonBody({ success: true, data: [] }), "unparseable", undefined],
  ];
  for (const [label, respond, reason, status] of failures) {
    it(`${label} → ${reason} · 원문 · 주소 · 비밀값 없음`, async () => {
      const server = createFakeAlertSettingsServer();
      server.override["GET /settings"] = () => respond();
      const result = await clientFor(server).readSettings();
      expectFailure(result, reason, status);
      expectNoForbiddenText(result, ALERT_SETTINGS_FORBIDDEN_IN_RESULTS);
    });
  }

  it("기한은 5초 — 응답하지 않으면 5초에 끊고 timeout(28초를 쓰지 않는다)", async () => {
    vi.useFakeTimers();
    const server = createFakeAlertSettingsServer();
    server.override["GET /settings"] = (_url, init) => hangUntilAborted(init);
    const timer = createTimerTimeoutSignal();
    const pending = track(clientFor(server, timer.factory).readSettings());
    await vi.advanceTimersByTimeAsync(4_999);
    expect(pending.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(pending.settled).toBe(true);
    expect(timer.requestedMilliseconds).toEqual([5_000]);
    expectFailure(pending.value as never, "timeout");
  });
});

describe("testSend — POST /settings/test-send", () => {
  it("한 번 · POST · JSON 본문 {requested_by} 그대로 · 설정용 비밀값 머리글 · X-Alert-Secret 없음 · 리다이렉트를 따라가지 않는다", async () => {
    const server = createFakeAlertSettingsServer();
    await clientFor(server).testSend(REQUESTED_BY);
    expect(server.requests).toHaveLength(1);
    const [request] = server.calls("POST", "/settings/test-send");
    expect(request.url.toString()).toBe(`${FAKE_ALERT_URL}/settings/test-send`);
    expect(request.body).toEqual({ requested_by: REQUESTED_BY });
    expect(request.headers.get("content-type")).toContain("application/json");
    expect(request.headers.get(ALERT_SETTINGS_HEADER)).toBe(FAKE_ALERT_SETTINGS_SECRET);
    expect(request.headers.get("x-alert-secret")).toBeNull();
    expect(request.init.redirect).toBe("manual");
  });

  it("우리 서비스 — X-Caller-Service: admin 하나 · 그 요청의 X-Request-Id 하나", async () => {
    const server = createFakeAlertSettingsServer();
    await runWithRequestId("alert_test_send_trace_02", () => clientFor(server).testSend(REQUESTED_BY));
    const [request] = server.requests;
    expect(request.headers.get("x-caller-service")).toBe("admin");
    expect(request.headers.get("x-request-id")).toBe("alert_test_send_trace_02");
  });

  it("보냄 → sent · 채널마다 결과(알림 서버가 준 차례 · 가린 사유 그대로)", async () => {
    const server = createFakeAlertSettingsServer();
    expect(await clientFor(server).testSend(REQUESTED_BY)).toEqual({
      kind: "sent", results: [
        { channel: "discord", delivered: true, reason: null },
        { channel: "slack", delivered: false, reason: "status 503" },
      ],
    });
  });

  it("429 too_soon → too_soon · 남은 초(retry_after_seconds)", async () => {
    const server = createFakeAlertSettingsServer();
    server.override["POST /settings/test-send"] = () => tooSoonResponse(17);
    expect(await clientFor(server).testSend(REQUESTED_BY)).toEqual({ kind: "too_soon", retryAfterSeconds: 17 });
  });

  it("401 → unauthorized", async () => {
    const server = createFakeAlertSettingsServer();
    const client = createAlertSettingsClient({ baseUrl: FAKE_ALERT_URL, settingsSecret: "fake-wrong-settings-secret", fetch: (input, init) => server.fetch(input, init) });
    expect(await client.testSend(REQUESTED_BY)).toMatchObject({ kind: "unauthorized" });
  });

  it.each(["ECONNREFUSED", "ENOTFOUND", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT"])("연결을 맺지 못함(%s) → unreachable(보내지 않았다)", async (code) => {
    const server = createFakeAlertSettingsServer();
    server.override["POST /settings/test-send"] = () => Promise.reject(undiciFetchFailure(code));
    const result = await clientFor(server).testSend(REQUESTED_BY);
    expect(result).toMatchObject({ kind: "unreachable" });
    expectNoForbiddenText(result, ALERT_SETTINGS_FORBIDDEN_IN_RESULTS);
  });

  const unknowns: [string, () => Response | Promise<Response>][] = [
    ["보낸 뒤 끊김(UND_ERR_SOCKET)", () => Promise.reject(undiciFetchFailure("UND_ERR_SOCKET"))],
    ["cause 없는 실패", () => Promise.reject(fetchFailureWithoutCause())],
    ["200 인데 본문을 읽다 끊김", () => bodyCutResponse(200)],
    ["200 인데 꼴이 틀림(results 없음)", () => jsonBody({ success: true, data: { rate_limit: { interval_seconds: 30, scope: "all_slots" } } })],
    ["500", () => textResponse(leakyErrorBody(), 500)],
    ["503", () => textResponse(leakyErrorBody(), 503)],
  ];
  for (const [label, respond] of unknowns) {
    it(`${label} → unknown(보냈을 수도 있다) · 다시 보내지 않는다 · 원문 없음`, async () => {
      const server = createFakeAlertSettingsServer();
      server.override["POST /settings/test-send"] = () => respond();
      const result = await clientFor(server).testSend(REQUESTED_BY);
      expect(result).toMatchObject({ kind: "unknown" });
      expect(server.requests).toHaveLength(1);
      expectNoForbiddenText(result, ALERT_SETTINGS_FORBIDDEN_IN_RESULTS);
    });
  }

  it.each([
    ["422 invalid_request", () => jsonBody({ success: false, error: { code: "invalid_request", detail: "requested_by" } }, 422), 422],
    ["404", () => textResponse(leakyErrorBody(), 404), 404],
    ["302(따라가지 않는다)", () => new Response(null, { status: 302, headers: { Location: "http://elsewhere.example.test/" } }), 302],
  ] as [string, () => Response, number][])("%s → unexpected(그 밖) · 상태만", async (_label, respond, status) => {
    const server = createFakeAlertSettingsServer();
    server.override["POST /settings/test-send"] = () => respond();
    const result = await clientFor(server).testSend(REQUESTED_BY);
    expect(result).toEqual({ kind: "unexpected", status });
    expect(server.requests).toHaveLength(1);
  });

  it("기한은 28초 — 27.999초에는 아직 기다리고 28초에 끊어 unknown(보냈을 수도 있다) · 한 번만 보낸다", async () => {
    vi.useFakeTimers();
    const server = createFakeAlertSettingsServer();
    server.override["POST /settings/test-send"] = (_url, init) => hangUntilAborted(init);
    const timer = createTimerTimeoutSignal();
    const pending = track(clientFor(server, timer.factory).testSend(REQUESTED_BY));
    await vi.advanceTimersByTimeAsync(27_999);
    expect(pending.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(pending.settled).toBe(true);
    expect(timer.requestedMilliseconds).toEqual([28_000]);
    expect(pending.value).toMatchObject({ kind: "unknown" });
    expect(server.requests).toHaveLength(1);
  });

  it("5초(다른 호출의 기한)에는 끊지 않는다 — 6초 뒤에 온 답도 받는다", async () => {
    vi.useFakeTimers();
    const server = createFakeAlertSettingsServer();
    server.override["POST /settings/test-send"] = (_url, init) => new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => resolve(jsonBody({ success: true, data: { results: [], rate_limit: { interval_seconds: 30, scope: "all_slots" } } })), 6_000);
      init.signal?.addEventListener("abort", () => { clearTimeout(timer); reject(init.signal!.reason); }, { once: true });
    });
    const timer = createTimerTimeoutSignal();
    const pending = track(clientFor(server, timer.factory).testSend(REQUESTED_BY));
    await vi.advanceTimersByTimeAsync(6_000);
    expect(pending.settled).toBe(true);
    expect(pending.value).toEqual({ kind: "sent", results: [] });
  });
});

describe("요청을 만들 수 없는 설정 — 부르지 않고 설정 없음(보냈을 수도 있다고 하지 않는다)", () => {
  it.each([
    ["한글이 든 설정용 비밀값", { baseUrl: FAKE_ALERT_URL, settingsSecret: "가짜-설정-비밀값-한글" }],
    ["계정 정보가 든 기준 주소", { baseUrl: FAKE_ALERT_URL.replace("://", "://fake-url-user:fake-url-pass@"), settingsSecret: FAKE_ALERT_SETTINGS_SECRET }],
  ] as [string, { baseUrl: string; settingsSecret: string }][])("%s → readSettings not_configured · testSend kind not_configured · fetch 0 · 값 · 주소 없음", async (_label, settings) => {
    const server = createFakeAlertSettingsServer();
    const client = createAlertSettingsClient({ ...settings, fetch: (input, init) => server.fetch(input, init) });
    const read = await client.readSettings();
    expectFailure(read, "not_configured");
    const sent = await client.testSend(REQUESTED_BY);
    expect(sent).toEqual({ kind: "not_configured" });
    expect(server.fetch).not.toHaveBeenCalled();
    for (const word of ["가짜-설정-비밀값-한글", "fake-url-user", "fake-url-pass"]) expect(JSON.stringify([read, sent])).not.toContain(word);
  });
});
