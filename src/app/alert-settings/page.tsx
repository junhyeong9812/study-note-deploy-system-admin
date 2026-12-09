/** 알림 설정 화면(/alert-settings) — 서버 쪽 진입 함수(loadAlertSettingsScreen)만 부른다. 세션 검증 · 알림 서버 호출은 그 함수가 한다.
 * 시험 발송은 POST /api/alert-settings/test-send 로 스크립트 없이 보낸다. */
import { AdminShell } from "@/features/admin-shell/ui/AdminShell";
import { loadAlertSettingsScreen } from "@/features/alert-settings/server/alert-settings-screen";
import { AlertSettingsScreen } from "@/features/alert-settings/ui/AlertSettingsScreen";
import { isTemporaryRestrictionActive } from "@/features/auth/server/temporary-restriction-status";

export const dynamic = "force-dynamic";

export const metadata = { title: "알림 설정 · study-note 어드민" };

export default async function AlertSettingsPage() {
  const screen = await loadAlertSettingsScreen();
  return (
    <AdminShell current="alert-settings" temporaryRestriction={isTemporaryRestrictionActive()}>
      <AlertSettingsScreen screen={screen} />
    </AdminShell>
  );
}
