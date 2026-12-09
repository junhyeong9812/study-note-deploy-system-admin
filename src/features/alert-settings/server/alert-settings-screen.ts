/** 알림 설정 화면의 서버 쪽 진입 — 세션 검증을 직접 부른 뒤에만 ALERT_URL · ALERT_SETTINGS_SECRET 을 읽고 알림 서버의 GET /settings 를 부른다(명세 ⑦ A2).
 * - loadAlertSettingsScreen(): 세션이 없으면 /login(알림 서버를 부르지 않는다).
 * - alertSettingsScreenResponse(request): GET /api/alert-settings — 세션이 없으면 401, 그 밖은 200 `{success:true,data:{settings}}`(no-store).
 * - 주소가 http(s) 로 해석되지 않거나 설정용 비밀값이 비면 부르지 않고 not_configured(ALERT_SECRET 으로 대신하지 않는다).
 * - 읽지 못하면 앱 로그 1줄(upstreamFailureLogLine("alert-settings", "settings", 결과) — ID 자리는 그 요청의 추적 ID) — 주소 · 비밀값 없음. */
import "server-only";
import { createAlertSettingsClient, type AlertSettings } from "@/features/alert-settings/lib/alert-settings-client";
import { requireApiSession, requireSession } from "@/features/auth/server/require-session";
import { readServerConfig } from "@/shared/config/server-config";
import { log } from "@/shared/lib/logger";
import { inRequestScope } from "@/shared/lib/request-id";
import { currentRequestId } from "@/shared/lib/request-scope";
import { screenDataResponse, upstreamFailureLogLine } from "@/shared/lib/screen-responses";
import { isHttpBaseUrl } from "@/shared/lib/upstream-fetch";
import { upstreamFailure, type UpstreamResult } from "@/shared/lib/upstream-result";

export interface AlertSettingsScreen {
  settings: UpstreamResult<AlertSettings>;
}

/** 세션 검증을 마친 뒤에만 부른다. */
async function buildAlertSettingsScreen(): Promise<AlertSettingsScreen> {
  const config = readServerConfig();
  const settings = !isHttpBaseUrl(config.alertUrl) || config.alertSettingsSecret.length === 0
    ? upstreamFailure("not_configured")
    : await createAlertSettingsClient({
      baseUrl: config.alertUrl, settingsSecret: config.alertSettingsSecret, fetch: (input, init) => fetch(input, init),
    }).readSettings();
  const logLine = upstreamFailureLogLine("alert-settings", "settings", settings);
  if (logLine !== null) void log(currentRequestId(), logLine, "warning");
  return { settings };
}

export async function loadAlertSettingsScreen(): Promise<AlertSettingsScreen> {
  return inRequestScope(async () => {
    await requireSession();
    return buildAlertSettingsScreen();
  });
}

export async function alertSettingsScreenResponse(_request: Request): Promise<Response> {
  return inRequestScope(async () => {
    const session = await requireApiSession();
    if (session instanceof Response) return session;
    return screenDataResponse(await buildAlertSettingsScreen(), null);
  });
}
