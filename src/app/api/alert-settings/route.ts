/** GET /api/alert-settings — 알림 설정 화면의 데이터(알림 서버의 GET /settings). 세션 검증 · 알림 서버 호출은 진입 함수가 한다(요청마다 실행, no-store). */
import { alertSettingsScreenResponse } from "@/features/alert-settings/server/alert-settings-screen";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return alertSettingsScreenResponse(request);
}
