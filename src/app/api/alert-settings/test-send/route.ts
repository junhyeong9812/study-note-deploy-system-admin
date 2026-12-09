/** POST /api/alert-settings/test-send — 시험 알림 보내기(폼). 출처 · 세션 · 간격 · 알림 서버 호출은 진입 함수가 한다. POST 만 내보낸다(그 밖의 메서드는 Next 가 405). */
import { alertTestSendResponse } from "@/features/alert-settings/server/alert-test-send";

export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return alertTestSendResponse(request);
}
