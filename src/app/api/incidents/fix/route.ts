/** POST /api/incidents/fix — 미리본 글로 고칠 글을 만들게 한다(폼). 검사와 호출은 진입 함수가 한다. GET 은 없다(Next 가 405). */
import { incidentFixStartResponse } from "@/features/incident-fix/server/incident-fix";

export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return incidentFixStartResponse(request);
}
