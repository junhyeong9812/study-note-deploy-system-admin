/** 가입 신청 화면(/accounts) — 서버 쪽 진입 함수(loadAccountsScreen)만 부른다. 세션 검증 · backend 호출은 그 함수가 한다.
 * 바꾸는 폼은 POST /api/accounts/change 로 스크립트 없이 보낸다. */
import { AccountsScreen } from "@/features/accounts/ui/AccountsScreen";
import { loadAccountsScreen } from "@/features/accounts/server/accounts-screen";
import { AdminShell } from "@/features/admin-shell/ui/AdminShell";
import { isTemporaryRestrictionActive } from "@/features/auth/server/temporary-restriction-status";

export const dynamic = "force-dynamic";

export const metadata = { title: "가입 신청 · study-note 어드민" };

export default async function AccountsPage() {
  const accounts = await loadAccountsScreen();
  return (
    <AdminShell current="accounts" temporaryRestriction={isTemporaryRestrictionActive()}>
      <AccountsScreen accounts={accounts} />
    </AdminShell>
  );
}
