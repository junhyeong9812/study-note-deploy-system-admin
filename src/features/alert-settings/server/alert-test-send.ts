/** 시험 발송의 서버 쪽 진입(POST /api/alert-settings/test-send) — 폼은 스크립트 없이 보낸다(본문의 칸은 없다 — 요청의 몸 · 질의는 보지 않는다).
 * 차례(앞 단계가 거절하면 뒤 단계가 없다 — 배포된 서버에서는 세션이 없으면 middleware 가 이보다 먼저 401):
 *   출처(isAllowedOrigin — 403 JSON origin_rejected) → 세션(requireApiSession — 401 JSON)
 *   → 계정 이름(requested_by = requestedByFor(ADMIN_USER) — null 이면 422 HTML, 다른 쓰기 동작과 같다)
 *   → 설정(ALERT_URL · ALERT_SETTINGS_SECRET — 비었거나 · 비밀값에 머리글로 실을 수 없는 글자 · 계정 정보가 든 주소처럼 요청을 만들 수 없으면 503 HTML. 간격보다 먼저라 간격을 먹지 않는다. ALERT_SECRET 으로 대신하지 않는다)
 *   → 어드민 안의 간격(세션마다 10초에 한 번 — 429 HTML "n초 뒤 다시". 부르지도 않을 요청이 간격을 먹지 않게 계정 · 설정 뒤에 센다)
 *   → 알림 서버 POST /settings/test-send 한 번(기한 28초 · 다시 보내지 않는다).
 * 확인 값 · 비밀번호는 묻지 않는다(잘못 눌러도 잃는 것이 없다 — 알림 서버가 30초에 한 번으로 막는다).
 * 응답(HTML · no-store · 스크립트 없음 · 모든 갈래에 "알림 설정으로 돌아가기"): 보냄 200(채널마다 성공 / 실패와 가린 사유 — 무력화) · 너무 잦음 429 ·
 *   설정 없음 503 · 비밀값이 다름 502 · 닿지 않음 502(보내지 않았다) · 모름 504("결과를 알 수 없음 — 채널을 직접 확인") · 그 밖 502.
 * 로그: 한 번에 한 줄 `alert-test-send:<결과> account=<계정>`(보냄은 뒤에 ` delivered=<성공 수>/<채널 수>`, 그 밖은 ` status=<n>`) — 채널의 사유 글 · 비밀값 · 알림 서버의 주소는 싣지 않는다.
 * 그 요청의 추적 ID 범위에서 돈다(⑬ T2g) — 로그 줄의 ID 자리와 알림 서버 호출의 `X-Request-Id` 가 그 값. */
import "server-only";
import {
  ALERT_SETTINGS_SECRET_HEADER, ALERT_TEST_SEND_PATH, canBuildRequest, createAlertSettingsClient, type AlertTestSendOutcome, type AlertTestSendResult,
} from "@/features/alert-settings/lib/alert-settings-client";
import { isAllowedOrigin } from "@/features/auth/lib/origin";
import { requireApiSession } from "@/features/auth/server/require-session";
import { requestedByFor } from "@/features/deploy-redeploy/lib/redeploy-requester";
import { escapeHtml } from "@/features/deploy-redeploy/server/redeploy-accept";
import { readServerConfig } from "@/shared/config/server-config";
import { log } from "@/shared/lib/logger";
import { inRequestScope } from "@/shared/lib/request-id";
import { currentRequestId } from "@/shared/lib/request-scope";
import { NO_STORE_HEADERS, errorResponse } from "@/shared/lib/responses";
import { isHttpBaseUrl, upstreamUrl } from "@/shared/lib/upstream-fetch";

/** 세션마다 시험 발송 사이의 간격(알림 서버의 30초 제한과 따로). */
export const ALERT_TEST_SEND_INTERVAL_MILLISECONDS = 10_000;

const ALERT_SETTINGS_SCREEN_PATH = "/alert-settings";

// 단순화: 간격은 이 프로세스의 메모리에서 센다 — 두 자리(blue · green)가 함께 받으면 자리마다 따로 세고, 다시 뜨면 비어 있다(뒤에 알림 서버의 30초 제한이 있다).
// 로그인의 공용 속도 제한(createRateLimiter)은 남은 시간을 알려 주지 않아 "n초 뒤 다시"를 그릴 수 없고, 그 부품은 로그인과 함께 쓰여 바꾸지 않는다 — 세션마다 마지막으로 받은 시각만 둔다.
export interface TestSendInterval {
  /** 받으면 null(그 시각을 남긴다), 간격 안이면 남은 초(올림 — 1 이상). */
  secondsUntilAllowed(sessionKey: string, now: number): number | null;
  /** 지금 기억하는 세션 수(읽기만 — 공용 속도 제한의 trackedIpCount 와 같은 자리). */
  trackedSessionCount(): number;
}

/** 세션마다 간격 하나. 차례 = 받은 시각 순(받을 때마다 맨 뒤로 옮긴다) → 앞에서부터 간격 밖인 것을 지운다(남는 것은 최근 간격 안에 받은 세션뿐).
 * 받은 시각이 지금보다 뒤면(시계가 뒤로 감) 낡은 값으로 보고 받는다 — 알림 서버의 판정(마지막 시각이 간격보다 더 미래일 때만 낡은 값)보다 너그럽다 · 뒤에 알림 서버의 30초가 있다. */
export function createTestSendInterval(intervalMilliseconds: number): TestSendInterval {
  const lastAcceptedBySession = new Map<string, number>();
  const within = (acceptedAt: number, now: number) => now >= acceptedAt && now - acceptedAt < intervalMilliseconds;
  return {
    secondsUntilAllowed(sessionKey, now) {
      for (const [key, acceptedAt] of lastAcceptedBySession) {
        if (within(acceptedAt, now)) break;
        lastAcceptedBySession.delete(key);
      }
      const acceptedAt = lastAcceptedBySession.get(sessionKey);
      if (acceptedAt !== undefined && within(acceptedAt, now)) {
        return Math.max(1, Math.ceil((intervalMilliseconds - (now - acceptedAt)) / 1000));
      }
      lastAcceptedBySession.delete(sessionKey);
      lastAcceptedBySession.set(sessionKey, now);
      return null;
    },
    trackedSessionCount() {
      return lastAcceptedBySession.size;
    },
  };
}

const sessionInterval = createTestSendInterval(ALERT_TEST_SEND_INTERVAL_MILLISECONDS);

function logOutcome(account: string, outcome: string, suffix = "", level: "info" | "warning" = "warning") {
  void log(currentRequestId(), `alert-test-send:${outcome} account=${account}${suffix}`, level);
}

/** 결과 화면 — 서버에서 그린 최소한의 HTML(스크립트 없음) · 알림 설정 화면으로 돌아가는 링크. 받은 글은 모두 escapeHtml 을 거친다.
 * 감시 대상 편집(alert-monitor-change)의 확인 · 결과 화면도 이 틀을 쓴다(extraHtml 은 부르는 쪽이 무력화한 HTML). */
export function resultPage(status: number, title: string, detail: string, extraHtml = "", backText = "알림 설정으로 돌아가기"): Response {
  const html = "<!doctype html><html lang=\"ko\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
    + "<title>알림 설정 · study-note 어드민</title></head>"
    + "<body style=\"font-family: system-ui, sans-serif; line-height: 1.6; margin: 0;\"><main style=\"max-width: 40rem; margin: 0 auto; padding: 1.5rem 1rem;\">"
    + `<h1 style="font-size: 1.25rem;">${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p>${extraHtml}`
    + `<p><a href="${ALERT_SETTINGS_SCREEN_PATH}">${escapeHtml(backText)}</a></p>`
    + "</main></body></html>";
  return new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8", ...NO_STORE_HEADERS } });
}

/** 설정 없음 — 비밀값이 없거나 · 머리글로 실을 수 없는 글자이거나 · ALERT_URL 을 쓸 수 없다. 아무것도 나가지 않았다(값 · 주소는 싣지 않는다). */
function notConfiguredPage(): Response {
  return resultPage(503, "알림 서버 설정이 없습니다", "어드민 서버의 알림 서버 설정용 비밀값(ALERT_SETTINGS_SECRET)이 없거나 쓸 수 없는 글자이거나, ALERT_URL 을 쓸 수 없어 보내지 않았습니다.");
}

function tooSoonPage(retryAfterSeconds: number | null, whose: string): Response {
  const wait = retryAfterSeconds === null ? "" : ` — ${retryAfterSeconds}초 뒤 다시 보낼 수 있습니다`;
  return resultPage(429, "시험 발송이 너무 잦습니다", `잠시 뒤 다시 시도하세요${wait}. (${whose})`);
}

/** 채널마다의 결과 표 — 채널 이름 · 사유는 알림 서버가 준 글이라 무력화한다. */
function outcomesHtml(results: AlertTestSendOutcome[]): string {
  if (results.length === 0) return "<p>보낼 채널이 없습니다(알림 서버에 설정된 채널이 없음).</p>";
  const rows = results.map((outcome) => `<tr><th scope="row">${escapeHtml(outcome.channel)}</th><td>${outcome.delivered ? "성공" : "실패"}</td>`
    + `<td>${outcome.reason === null ? "—" : escapeHtml(outcome.reason)}</td></tr>`);
  return "<table><thead><tr><th scope=\"col\">채널</th><th scope=\"col\">결과</th><th scope=\"col\">사유</th></tr></thead>"
    + `<tbody>${rows.join("")}</tbody></table>`;
}

/** 알림 서버의 답 → 로그 한 줄 + 결과 화면. */
function responseForTestSend(result: AlertTestSendResult, account: string): Response {
  switch (result.kind) {
    case "sent": {
      const delivered = result.results.filter((outcome) => outcome.delivered).length;
      logOutcome(account, "sent", ` delivered=${delivered}/${result.results.length}`, "info");
      return resultPage(200, "시험 알림을 보냈습니다 — 채널마다의 결과", `성공 ${delivered} · 실패 ${result.results.length - delivered}`, outcomesHtml(result.results));
    }
    case "too_soon":
      logOutcome(account, "too_soon");
      return tooSoonPage(result.retryAfterSeconds, "알림 서버의 간격 — 30초에 한 번");
    case "not_configured":
      logOutcome(account, "not_configured");
      return notConfiguredPage();
    case "unauthorized":
      logOutcome(account, "unauthorized");
      return resultPage(502, "보내지 못했습니다", "알림 서버가 어드민의 설정 비밀값을 받지 않았습니다. 두 서버의 ALERT_SETTINGS_SECRET 이 같은지 확인하세요.");
    case "unreachable":
      logOutcome(account, "unreachable");
      return resultPage(502, "보내지 못했습니다 — 알림 서버에 닿지 않았습니다", "알림 서버에 연결하지 못했습니다(요청이 나가지 않았습니다).");
    case "unknown":
      logOutcome(account, "unknown", result.status !== undefined ? ` status=${result.status}` : "");
      return resultPage(504, "결과를 알 수 없음 — 채널을 직접 확인하세요",
        `알림 서버의 답을 받지 못했거나(28초 기한 · 연결이 끊김) 알림 서버가 오류로 답했습니다${result.status !== undefined ? ` (HTTP ${result.status})` : ""}. `
        + "보냈을 수도 있습니다 — 채널에 시험 알림이 왔는지 직접 확인하세요. 같은 요청을 다시 보내지 않았습니다.");
    case "unexpected":
      logOutcome(account, "unexpected", ` status=${result.status}`);
      return resultPage(502, "보내지 못했습니다", `알림 서버가 예상하지 못한 응답을 했습니다 (HTTP ${result.status}). 알림 서버의 판과 어드민의 판이 맞는지 확인하세요.`);
  }
}

export async function alertTestSendResponse(request: Request): Promise<Response> {
  return inRequestScope(async () => {
    const config = readServerConfig();
    const requestedBy = requestedByFor(config.adminUser);
    const account = requestedBy !== null ? config.adminUser : "(not_allowed)";

    // 1 출처 — 로그인 · 다른 쓰기 동작과 같은 검사
    if (!isAllowedOrigin(request.headers.get("origin"), config.adminOrigin)) {
      logOutcome(account, "origin_rejected");
      return errorResponse(403, "origin_rejected");
    }
    // 2 세션
    const session = await requireApiSession();
    if (session instanceof Response) {
      logOutcome(account, "unauthenticated");
      return session;
    }
    // 3 계정 이름 — requested_by 로 쓸 수 없으면 알림 서버를 부르지 않는다
    if (requestedBy === null) {
      logOutcome(account, "account_not_allowed");
      return resultPage(422, "이 계정 이름으로는 시험 알림을 보낼 수 없습니다", "보낸 사람으로 남기는 이름(admin:계정)은 영문 · 숫자 · . _ - 만 받습니다. 계정 이름(ADMIN_USER)을 바꾼 뒤 다시 시도하세요.");
    }
    // 4 설정 — 설정용 비밀값만(ALERT_SECRET 으로 대신하지 않는다)
    if (!isHttpBaseUrl(config.alertUrl) || config.alertSettingsSecret.length === 0
      || !canBuildRequest(upstreamUrl(config.alertUrl, ALERT_TEST_SEND_PATH), { [ALERT_SETTINGS_SECRET_HEADER]: config.alertSettingsSecret })) {
      logOutcome(account, "not_configured");
      return notConfiguredPage();
    }
    // 5 어드민 안의 간격 — 세션마다
    const waitSeconds = sessionInterval.secondsUntilAllowed(String(session.issuedAt), Date.now());
    if (waitSeconds !== null) {
      logOutcome(account, "rate_limited");
      return tooSoonPage(waitSeconds, `어드민의 간격 — 세션마다 ${ALERT_TEST_SEND_INTERVAL_MILLISECONDS / 1000}초에 한 번`);
    }
    // 6 알림 서버 호출 한 번
    const client = createAlertSettingsClient({
      baseUrl: config.alertUrl, settingsSecret: config.alertSettingsSecret, fetch: (input, init) => fetch(input, init),
    });
    return responseForTestSend(await client.testSend(requestedBy), account);
  });
}
