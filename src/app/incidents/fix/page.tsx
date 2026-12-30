/** 수정하기 화면 — 서버 쪽 진입 함수(loadIncidentFixScreen)만 부른다. 내비게이션의 현재 화면은 "문제". */
import { AdminShell } from "@/features/admin-shell/ui/AdminShell";
import { isTemporaryRestrictionActive } from "@/features/auth/server/temporary-restriction-status";
import { loadIncidentFixScreen } from "@/features/incident-fix/server/incident-fix";
import { IncidentFixScreen } from "@/features/incident-fix/ui/IncidentFixScreen";
import type { SearchParamsInput } from "@/shared/lib/upstream-result";

export const dynamic = "force-dynamic";

export const metadata = { title: "수정하기 · study-note 어드민" };

export default async function IncidentFixPage({ searchParams }: { searchParams: Promise<SearchParamsInput> }) {
  const outcome = await loadIncidentFixScreen(await searchParams);
  return (
    <AdminShell current="incidents" temporaryRestriction={isTemporaryRestrictionActive()}>
      <IncidentFixScreen outcome={outcome} />
    </AdminShell>
  );
}
