/** POST /api/alert-settings/monitors/remove — 감시 대상 빼기(폼 · 두 걸음). 출처 · 세션 · 확인 값 · 알림 서버 호출은 진입 함수가 한다. POST 만 내보낸다(그 밖의 메서드는 Next 가 405). */
import { alertMonitorChangeResponse } from "@/features/alert-settings/server/alert-monitor-change";

export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return alertMonitorChangeResponse(request, "remove");
}
