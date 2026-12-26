/** GET /api/accounts — 가입 신청 화면의 데이터. 세션 검증 · backend 호출은 진입 함수가 한다(요청마다 실행, no-store). */
import { accountsScreenResponse } from "@/features/accounts/server/accounts-screen";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return accountsScreenResponse(request);
}
