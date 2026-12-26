/** 가입 신청 화면 — 받은 값만 그린다(서버 컴포넌트 · 스크립트 없음). 단추는 계정마다 폼 하나이고, 누른 단추의 이름이 할 일이다.
 * 폼에는 계정 번호와 화면이 본 상태만 싣는다 — 이름은 서버가 바꾸기 직전에 다시 읽는다. */
import {
  ACCOUNTS_PATH, ACCOUNT_ACTIONS, ACCOUNT_CHANGE_ACTION, ACCOUNT_SECRET_MISMATCH_TEXT, ACCOUNT_STATUSES, ACCOUNT_STATUS_TITLES, actionsFor, blockConfiguredAccountText,
  githubLoginText, githubProfileHref,
  type Account, type AccountList, type AccountStatus,
} from "@/features/accounts/lib/accounts";
import styles from "@/features/accounts/ui/AccountsScreen.module.css";
import { formatKoreanTime } from "@/features/deploys/lib/deploy-format";
import type { UpstreamFailure, UpstreamResult } from "@/shared/lib/upstream-result";
import parts from "@/shared/ui/screen-parts.module.css";

const EMPTY_TEXTS: Readonly<Record<AccountStatus, string>> = {
  pending: "기다리는 신청이 없습니다.", approved: "이용 중인 계정이 없습니다.", rejected: "거절한 계정이 없습니다.", suspended: "정지한 계정이 없습니다.",
};

/** 설정으로 허용한 계정은 상태가 무엇이든 지금 쓸 수 있으므로 "이용 중"에 둔다. */
function groupOf(account: Account): AccountStatus {
  return account.allowedByConfiguration ? "approved" : account.status;
}

/** 마지막 로그인의 글 — 신청만 했거나 거절된 계정은 로그인할 수 없으므로 말하지 않는다(null). */
function lastLoginText(account: Account): string | null {
  if (account.lastLoginAt !== null) return `마지막 로그인 ${formatKoreanTime(account.lastLoginAt)}`;
  return account.status === "approved" || account.status === "suspended" ? "아직 로그인하지 않음" : null;
}

function AccountActions({ account, name }: { account: Account; name: string }) {
  return (
    <form className={styles.actions} method="post" action={ACCOUNT_CHANGE_ACTION}>
      <input type="hidden" name="account_id" value={account.id} />
      <input type="hidden" name="from" value={account.status} />
      {actionsFor(account.status).map((action) => (
        <button key={action} className={action === "delete" ? `${styles.button} ${styles.danger}` : styles.button} type="submit" name="action" value={action}
          aria-label={`${ACCOUNT_ACTIONS[action].label} — ${name}`}>
          {ACCOUNT_ACTIONS[action].label}
        </button>
      ))}
    </form>
  );
}

function AccountRow({ account, loginAvailable }: { account: Account; loginAvailable: boolean }) {
  const name = githubLoginText(account.githubLogin);
  const href = githubProfileHref(account.githubLogin);
  const lastLogin = lastLoginText(account);
  return (
    <li className={styles.account}>
      <div className={styles.about}>
        <p className={styles.name}>
          {href === null ? <bdi>{name}</bdi> : <a href={href} rel="noreferrer">{name}</a>}
          {account.allowedByConfiguration
            ? <span className={styles.badge}>설정으로 허용</span>
            : <span className={styles.badge}>{ACCOUNT_STATUS_TITLES[account.status]}</span>}
        </p>
        <p className={styles.meta}>{`GitHub 번호 ${account.githubId} · 신청 ${formatKoreanTime(account.appliedAt)}`}</p>
        {account.statusChangedAt !== null && <p className={styles.meta}>{`상태를 바꾼 때 ${formatKoreanTime(account.statusChangedAt)}`}</p>}
        {lastLogin !== null && <p className={styles.meta}>{lastLogin}</p>}
      </div>
      {account.allowedByConfiguration && <p className={styles.meta}>{blockConfiguredAccountText(account.status)}</p>}
      {!account.allowedByConfiguration && loginAvailable && <AccountActions account={account} name={name} />}
    </li>
  );
}

function intakeText(list: AccountList): string {
  if (!list.loginAvailable || list.pendingLimit === 0) return "신청을 받지 않는 중";
  return list.pendingCount >= list.pendingLimit ? "대기가 가득 차 새 신청을 받지 않는 중" : "신청을 받는 중";
}

function AccountListBody({ list }: { list: AccountList }) {
  return (
    <>
      <p className={styles.intake}>
        <strong>{intakeText(list)}</strong>
        <span className={styles.meta}>{`대기 ${list.pendingCount}명 · 상한 ${list.pendingLimit}명`}</span>
      </p>
      {!list.loginAvailable && <p className={styles.failure} role="status">로그인이 꺼져 있습니다. 승인한 사람도 지금은 로그인할 수 없습니다. 로그인 설정을 고칠 때까지 승인 · 거절 · 정지 · 삭제를 할 수 없습니다.</p>}
      {list.truncated && <p className={styles.failure} role="status">계정이 많아 일부만 보입니다. 기다리는 신청은 모두 보입니다.</p>}
      {list.accounts.length === 0 ? <p className={parts.empty}>아직 신청이 없습니다.</p> : (
        <>
          {list.loginAvailable && <p className={styles.meta}>승인 · 정지 풀기 · 삭제는 다음 화면에서 비밀번호를 다시 확인합니다. 거절과 정지는 곧바로 바뀝니다.</p>}
          {ACCOUNT_STATUSES.map((status) => {
            const accounts = list.accounts.filter((account) => groupOf(account) === status);
            return (
              <section key={status} className={styles.section} aria-labelledby={`accounts-${status}-title`}>
                <h2 className={styles.sectionTitle} id={`accounts-${status}-title`}>{`${ACCOUNT_STATUS_TITLES[status]} ${accounts.length}`}</h2>
                {accounts.length === 0 ? <p className={styles.meta}>{EMPTY_TEXTS[status]}</p>
                  : <ul className={styles.accounts}>{accounts.map((account) => <AccountRow key={account.id} account={account} loginAvailable={list.loginAvailable} />)}</ul>}
              </section>
            );
          })}
        </>
      )}
    </>
  );
}

function failureText(failure: UpstreamFailure): string {
  if (failure.reason === "not_configured") return "설정 없음 — 어드민과 backend 에 같은 ACCOUNT_ADMIN_SECRET 을 넣으면 신청을 볼 수 있습니다.";
  if (failure.reason === "unauthorized") return `지금 읽지 못했습니다 — ${ACCOUNT_SECRET_MISMATCH_TEXT}`;
  return `지금 읽지 못했습니다 — ${failure.message}`;
}

export function AccountsScreen({ accounts }: { accounts: UpstreamResult<AccountList> }) {
  return (
    <main className={styles.main}>
      <div className={parts.heading}>
        <h1 className={parts.title}>가입 신청</h1>
        <a className={styles.refresh} href={ACCOUNTS_PATH}>지금 새로 고침</a>
      </div>
      {accounts.ok ? <AccountListBody list={accounts.value} /> : (
        <p className={styles.failure} role="alert">{failureText(accounts)}</p>
      )}
    </main>
  );
}
