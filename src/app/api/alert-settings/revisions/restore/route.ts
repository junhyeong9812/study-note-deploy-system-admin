/** POST /api/alert-settings/revisions/restore — 앞 판으로 되돌리기(폼 · 두 걸음 · 비밀번호 재확인). 출처 · 세션 · 확인 값 · 비밀번호 · 알림 서버 호출은 진입 함수가 한다. POST 만 내보낸다(그 밖의 메서드는 Next 가 405). */
import { alertMonitorChangeResponse } from "@/features/alert-settings/server/alert-monitor-change";

export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return alertMonitorChangeResponse(request, "restore");
}
