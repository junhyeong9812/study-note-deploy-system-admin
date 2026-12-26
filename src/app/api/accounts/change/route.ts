/** POST /api/accounts/change — 승인 · 거절 · 정지 · 정지 풀기 · 삭제(폼). 출처 · 세션 · 입력 · 비밀번호 재확인 · backend 호출은 진입 함수가 한다. */
import { accountChangeResponse } from "@/features/accounts/server/account-change";

export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return accountChangeResponse(request);
}
