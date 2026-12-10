/** 알림 설정 화면 — 받은 값만 그린다(서버 컴포넌트 · 스크립트 없음). 알림 서버를 부르지 않고, 서버 모듈 · 클라이언트 · 설정을 값으로 임포트하지 않는다.
 * 칸 여섯(감시 대상 · 채널 · 규칙 · 시험 발송 · 감시 대상 더하기 · 판의 기록). 알림 서버가 준 글은 React 가 글로 그린다(태그가 되지 않는다).
 * 읽지 못하면 화면은 뜨고 까닭을 한 줄로(role=alert — 고정 사유와 확인할 설정의 이름만, 주소 · 비밀값 없음) · 아는 칸이 빠지거나 꼴이 다르면 그 칸만 "알 수 없음".
 * 시험 발송은 POST /api/alert-settings/test-send 로 스크립트 없이 보낸다(숨은 칸 · 확인 값 · 비밀번호 없음 — 보낸 사람은 서버가 정한다).
 * 편집(명세 ⑦ A3): 감시 대상 칸의 머리에 도는 판 · 곧 적용될 판 · 비상의 까닭, 줄마다 고치기 · 빼기 폼 · 더하기 폼 · 판의 기록과 "이 판으로 되돌리기" —
 *   모두 스크립트 없는 POST 폼이고 첫 걸음(확인 화면)으로 간다(비밀번호 · 확인 값은 확인 화면에서). 판 기능을 쓸 수 없으면(저장된 판이 없음 · 판의 기록을 읽지 못함 ·
 *   고를 수 있는 주소 설정을 받지 못함) 편집 칸은 까닭 한 줄만 보이고 폼을 그리지 않는다. 편집 칸의 까닭 줄은 role=alert 가 아니다(화면을 읽지 못한 까닭 한 줄만 그것이다). */
import type { ReactNode } from "react";
import type {
  AlertChannel, AlertMonitor, AlertMonitorSettings, AlertRevisionState, AlertRevisionSummary, AlertRules,
} from "@/features/alert-settings/lib/alert-settings-client";
import type { AlertSettingsScreen as AlertSettingsScreenData } from "@/features/alert-settings/server/alert-settings-screen";
import { formatKoreanTime } from "@/features/deploys/lib/deploy-format";
import type { UpstreamFailure } from "@/shared/lib/upstream-result";
import parts from "@/shared/ui/screen-parts.module.css";
import styles from "@/features/alert-settings/ui/AlertSettingsScreen.module.css";

const ALERT_SETTINGS_PATH = "/alert-settings";
const ALERT_TEST_SEND_ACTION = "/api/alert-settings/test-send";
const MONITOR_ADD_ACTION = "/api/alert-settings/monitors/add";
const MONITOR_EDIT_ACTION = "/api/alert-settings/monitors/edit";
const MONITOR_REMOVE_ACTION = "/api/alert-settings/monitors/remove";
const REVISION_RESTORE_ACTION = "/api/alert-settings/revisions/restore";
/** 정상의 기준 — 알림 서버의 감시 파일이 받는 값(A1 의 검사와 같다) */
const EXPECTATIONS = ["status", "components"] as const;
/** 가린 주소 `${MONITOR_*_URL}<경로>` → 주소 설정의 이름과 경로(고치기 폼의 처음 값) */
const MASKED_ADDRESS = /^\$\{(MONITOR_[A-Z0-9_]+_URL)\}(.*)$/s;
const UNKNOWN = "알 수 없음";

/** 까닭 뒤에 붙이는 안내 — 확인할 설정의 이름만(값 · 주소는 싣지 않는다). */
const FAILURE_HINTS: Partial<Record<UpstreamFailure["reason"], string>> = {
  not_configured: " — 어드민 서버의 ALERT_SETTINGS_SECRET(알림 서버의 설정용 비밀값) · ALERT_URL 을 확인하세요",
  unauthorized: " — 알림 서버가 설정용 비밀값을 받지 않았습니다. 두 서버의 ALERT_SETTINGS_SECRET 이 같은지 확인하세요",
};

/** 비상의 까닭(알림 서버의 낱말) → 사람의 말. 모르는 낱말은 그대로(글로) 보인다. */
const EMERGENCY_REASONS: Record<string, string> = {
  store_unavailable: "설정 저장소를 쓸 수 없어 감시 파일(monitors.yml)로 도는 중입니다",
  revision_unresolvable: "최신 판을 이 자리에서 풀 수 없어 앞 판으로 도는 중입니다",
  seed_unconvertible: "감시 파일을 판으로 옮길 수 없어 감시 파일로 도는 중입니다",
};

type SectionKey = "monitors" | "channels" | "rules" | "test-send" | "monitor-add" | "revisions";

/** 편집할 수 있는가 — 할 수 있으면 고를 수 있는 주소 설정, 아니면 까닭 한 줄. */
type EditState = { ok: true; addressVariables: string[]; runningRevision: number | null; latestRevision: number } | { ok: false; reason: string };

const NO_REVISIONS = "판 기능을 쓸 수 없습니다";

function editStateOf(settings: AlertSettingsScreenData["settings"], revisions: AlertSettingsScreenData["revisions"]): EditState {
  if (!settings.ok) return { ok: false, reason: "알림 설정을 읽지 못해 감시 대상을 고칠 수 없습니다(위의 까닭)." };
  const state = settings.value.revisionState;
  if (state.latestRevision === null || revisions === null) {
    return { ok: false, reason: `${NO_REVISIONS} — 알림 서버에 저장된 판이 없습니다(판 기능 전의 알림 서버이거나 판 저장소를 쓸 수 없는 자리). 감시는 그대로 돕니다.` };
  }
  if (!revisions.ok) {
    return { ok: false, reason: revisions.reason === "unavailable"
      ? `${NO_REVISIONS} — 알림 서버의 판 저장소를 쓸 수 없습니다. 감시는 그대로 돕니다.`
      : `${NO_REVISIONS} — 판의 기록을 읽지 못했습니다(${revisions.message}).` };
  }
  if (state.addressVariables === null) return { ok: false, reason: `${NO_REVISIONS} — 알림 서버가 고를 수 있는 주소 설정을 주지 않았습니다.` };
  return { ok: true, addressVariables: state.addressVariables, runningRevision: state.revision, latestRevision: state.latestRevision };
}

function Section({ sectionKey, title, children }: { sectionKey: SectionKey; title: string; children: ReactNode }) {
  const titleId = `alert-settings-${sectionKey}-title`;
  return (
    <section className={styles.section} aria-labelledby={titleId}>
      <h2 className={styles.sectionTitle} id={titleId}>{title}</h2>
      {children}
    </section>
  );
}

function Unknown() {
  return <span className={styles.unknown}>{UNKNOWN}</span>;
}

function textOr(value: string | null): ReactNode {
  return value === null ? <Unknown /> : value;
}

function secondsOr(value: number | null): ReactNode {
  return value === null ? <Unknown /> : `${value}초`;
}

function AddressVariableSelect({ id, choices, selected }: { id: string; choices: string[]; selected: string }) {
  return (
    <select id={id} name="address_variable" required defaultValue={choices.includes(selected) ? selected : ""}>
      <option value="">고르세요</option>
      {choices.map((choice) => <option key={choice} value={choice}>{choice}</option>)}
    </select>
  );
}

function ExpectSelect({ id, selected }: { id: string; selected: string }) {
  return (
    <select id={id} name="expect" required defaultValue={(EXPECTATIONS as readonly string[]).includes(selected) ? selected : "status"}>
      {EXPECTATIONS.map((value) => <option key={value} value={value}>{value}</option>)}
    </select>
  );
}

/** (이름) · 주소 설정(고르기) · 경로 · 정상의 기준 — 더하기 · 고치기 폼이 함께 쓴다. 고치기는 이름을 바꾸지 않아 name 이 null(이름 칸 없음). idPrefix 로 라벨을 잇는다. */
function MonitorFields({ idPrefix, choices, name, addressVariable, path, expect }: {
  idPrefix: string; choices: string[]; name: string | null; addressVariable: string; path: string; expect: string;
}) {
  return (
    <div className={styles.fields}>
      {name !== null && (
        <label className={styles.field} htmlFor={`${idPrefix}-name`}>이름(영문 소문자 · 숫자 · -)
          <input id={`${idPrefix}-name`} name="name" required maxLength={40} pattern="[a-z0-9\-]{1,40}" autoComplete="off" defaultValue={name} />
        </label>
      )}
      <label className={styles.field} htmlFor={`${idPrefix}-address`}>주소 설정
        <AddressVariableSelect id={`${idPrefix}-address`} choices={choices} selected={addressVariable} />
      </label>
      <label className={styles.field} htmlFor={`${idPrefix}-path`}>경로(/ 로 시작)
        <input id={`${idPrefix}-path`} name="path" required maxLength={201} autoComplete="off" defaultValue={path} />
      </label>
      <label className={styles.field} htmlFor={`${idPrefix}-expect`}>정상의 기준
        <ExpectSelect id={`${idPrefix}-expect`} selected={expect} />
      </label>
    </div>
  );
}

/** 줄의 고치기(접어 둔 폼) · 빼기 — 둘 다 확인 화면으로 간다. */
function MonitorRowActions({ monitor, index, choices }: { monitor: AlertMonitor & { name: string }; index: number; choices: string[] }) {
  const masked = monitor.address === null ? null : MASKED_ADDRESS.exec(monitor.address);
  return (
    <div className={styles.rowActions}>
      <details>
        <summary aria-label={`${monitor.name} 고치기`}>고치기</summary>
        <form className={styles.form} method="post" action={MONITOR_EDIT_ACTION}>
          <input type="hidden" name="target" value={monitor.name} />
          <p className={styles.note}>{`${monitor.name} 의 주소 설정 · 경로 · 정상의 기준을 고칩니다. 이름을 바꾸려면 빼고 다시 더하세요(빼기는 비밀번호를 다시 묻습니다).`}</p>
          <MonitorFields idPrefix={`alert-monitor-edit-${index}`} choices={choices} name={null}
            addressVariable={masked?.[1] ?? ""} path={masked?.[2] ?? ""} expect={monitor.expect ?? ""} />
          <button className={styles.submit} type="submit">고치기 — 확인 화면으로</button>
        </form>
      </details>
      <form method="post" action={MONITOR_REMOVE_ACTION}>
        <input type="hidden" name="target" value={monitor.name} />
        <button className={styles.danger} type="submit" aria-label={`${monitor.name} 빼기`}>빼기</button>
      </form>
    </div>
  );
}

function MonitorsBody({ monitors, edit }: { monitors: AlertMonitor[] | null; edit: EditState }) {
  if (monitors === null) return <p className={styles.unknown}>{`${UNKNOWN} — 알림 서버가 준 감시 대상의 꼴이 맞지 않습니다`}</p>;
  if (monitors.length === 0) return <p className={parts.empty}>감시 대상이 없습니다.</p>;
  return (
    <div className={styles.scroller}>
      <table className={`${styles.table} ${styles.monitorTable}`}>
        <thead>
          <tr>
            <th scope="col">이름</th><th scope="col">주소(가린 꼴)</th><th scope="col">정상의 기준</th>
            {edit.ok && <th className={styles.nowrap} scope="col">바꾸기</th>}
          </tr>
        </thead>
        <tbody>
          {monitors.map((monitor, index) => (
            <tr key={index}>
              <th scope="row">{textOr(monitor.name)}</th>
              <td className={styles.address}>{textOr(monitor.address)}</td>
              <td>{textOr(monitor.expect)}</td>
              {edit.ok && (
                <td className={styles.nowrap}>{monitor.name === null ? <Unknown /> : <MonitorRowActions monitor={{ ...monitor, name: monitor.name }} index={index} choices={edit.addressVariables} />}</td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 감시 대상 칸의 머리 — 도는 판 · 곧 적용될 판 · 비상의 까닭(사람의 말 — 모르는 낱말은 그대로). */
function RevisionHeading({ state }: { state: AlertRevisionState }) {
  const pending = state.revision !== null && state.latestRevision !== null && state.latestRevision > state.revision;
  const reasonText = state.emergencyReason === null ? `까닭 ${UNKNOWN}` : (EMERGENCY_REASONS[state.emergencyReason] ?? `까닭: ${state.emergencyReason}`);
  return (
    <>
      {state.revision !== null && <p className={styles.meta}>{`도는 판: 판 ${state.revision}`}</p>}
      {pending && <p className={styles.meta}>{`판 ${state.latestRevision} 이 곧 적용됩니다(다음 감시 바퀴 — 30초 안).`}</p>}
      {state.emergency === true && <p className={styles.failure}>{`비상 설정으로 도는 중 — ${reasonText}`}</p>}
    </>
  );
}

function MonitorAddBody({ edit }: { edit: EditState }) {
  if (!edit.ok) return <p className={styles.unknown}>{edit.reason}</p>;
  return (
    <>
      <p className={styles.note}>
        주소는 알림 서버의 설정에 있는 주소 설정(MONITOR_*_URL)을 고르고 경로만 적습니다. 새 서비스의 주소가 필요하면 서버의 설정에 먼저 더해야 합니다.
        저장하기 전에 그 주소를 한 번 불러 본 결과를 확인 화면에서 보입니다.
      </p>
      <form className={styles.form} method="post" action={MONITOR_ADD_ACTION}>
        <MonitorFields idPrefix="alert-monitor-add" choices={edit.addressVariables} name="" addressVariable="" path="/" expect="status" />
        <button className={styles.submit} type="submit">더하기 — 확인 화면으로</button>
      </form>
    </>
  );
}

function namesOr(summary: AlertRevisionSummary, pick: (summary: Exclude<AlertRevisionSummary["summary"], null | "uncountable">) => string[]): ReactNode {
  if (!summary.readable) return <span className={styles.unknown}>읽을 수 없음</span>;
  if (summary.summary === null) return <Unknown />;
  if (summary.summary === "uncountable") return <span className={styles.unknown}>앞 판을 읽을 수 없어 셀 수 없음</span>;
  const names = pick(summary.summary);
  return names.length === 0 ? "—" : names.join(", ");
}

function appliedText(applied: boolean | null): ReactNode {
  if (applied === null) return <Unknown />;
  return applied ? "적용됨" : "적용 전";
}

function RevisionsBody({ revisions, edit }: { revisions: AlertSettingsScreenData["revisions"]; edit: EditState }) {
  if (revisions === null || !revisions.ok) return <p className={styles.unknown}>{edit.ok ? NO_REVISIONS : edit.reason}</p>;
  if (revisions.value.length === 0) return <p className={parts.empty}>판이 없습니다.</p>;
  /** 되돌리기 단추가 없는 까닭(있으면 null) — 저장된 최신 판(되돌려도 바뀐 것이 없다) · 읽을 수 없는 판 둘뿐. 도는 판은 숨기지 않는다
   * (최신 판이 아니면 도는 판으로 되돌리기가 곧 적용될 변경의 취소 · 깨진 최신 판에서 빠져나오는 길이다). 편집을 못 하면 "—". */
  const noRestoreReason = (summary: AlertRevisionSummary): string | null => {
    if (!edit.ok) return "—";
    const reasons = [
      ...(summary.id === edit.latestRevision ? ["최신 판"] : []),
      ...(summary.readable ? [] : ["읽을 수 없음"]),
    ];
    return reasons.length === 0 ? null : reasons.join(" · ");
  };
  return (
    <>
      <p className={styles.note}>최근 50개. 되돌리기는 그 판의 목록으로 새 판을 만들어 다음 감시 바퀴에 적용합니다(확인 화면에서 비밀번호를 다시 묻습니다).</p>
      {!edit.ok && <p className={styles.unknown}>{edit.reason}</p>}
      <div className={styles.scroller}>
        <table className={`${styles.table} ${styles.revisionTable}`}>
          <thead>
            <tr>
              <th scope="col">판</th><th scope="col">시각</th><th scope="col">누가</th><th scope="col">대상 수</th>
              <th scope="col">더함</th><th scope="col">뺌</th><th scope="col">고침</th><th scope="col">적용</th><th className={styles.nowrap} scope="col">되돌리기</th>
            </tr>
          </thead>
          <tbody>
            {revisions.value.map((summary) => (
              <tr key={summary.id}>
                <th className={styles.nowrap} scope="row">{`판 ${summary.id}`}</th>
                <td>{summary.createdAt === null ? <Unknown /> : formatKoreanTime(summary.createdAt)}</td>
                <td>{textOr(summary.createdBy)}</td>
                <td>{summary.readable ? (summary.monitorCount === null ? <Unknown /> : String(summary.monitorCount)) : <span className={styles.unknown}>읽을 수 없음</span>}</td>
                <td>{namesOr(summary, (difference) => difference.added)}</td>
                <td>{namesOr(summary, (difference) => difference.removed)}</td>
                <td>{namesOr(summary, (difference) => difference.changed)}</td>
                <td className={styles.nowrap}>{appliedText(summary.applied)}{edit.ok && summary.id === edit.runningRevision && " · 도는 판"}</td>
                <td className={styles.nowrap}>
                  {noRestoreReason(summary) === null
                    ? (
                      <form method="post" action={REVISION_RESTORE_ACTION}>
                        <input type="hidden" name="revision" value={String(summary.id)} />
                        <button className={styles.danger} type="submit" aria-label={`판 ${summary.id} 로 되돌리기`}>이 판으로 되돌리기</button>
                      </form>
                    )
                    : <span className={styles.unknown}>{noRestoreReason(summary)}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function configuredText(configured: boolean | null): ReactNode {
  if (configured === null) return <Unknown />;
  return configured ? "설정됨" : "설정 안 됨";
}

function ChannelsBody({ channels }: { channels: AlertChannel[] | null }) {
  if (channels === null) return <p className={styles.unknown}>{`${UNKNOWN} — 알림 서버가 준 채널의 꼴이 맞지 않습니다`}</p>;
  if (channels.length === 0) return <p className={parts.empty}>채널이 없습니다.</p>;
  return (
    <div className={styles.scroller}>
      <table className={styles.table}>
        <thead>
          <tr><th scope="col">종류</th><th scope="col">설정</th><th scope="col">보내는 차례</th></tr>
        </thead>
        <tbody>
          {channels.map((channel, index) => (
            <tr key={index}>
              <th scope="row">{textOr(channel.kind)}</th>
              <td>{configuredText(channel.configured)}</td>
              <td>{channel.order === null ? "—" : String(channel.order)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function summaryText(rules: AlertRules): ReactNode {
  if (rules.summaryCron === null && rules.summaryZone === null) return <Unknown />;
  return `${rules.summaryCron ?? UNKNOWN} (${rules.summaryZone ?? `시간대 ${UNKNOWN}`})`;
}

function activeText(active: boolean | null): ReactNode {
  if (active === null) return <Unknown />;
  return active ? "예" : "아니오";
}

function RulesBody({ rules, active }: { rules: AlertRules; active: boolean | null }) {
  const rows: [string, ReactNode][] = [
    ["연속 실패 수", rules.failureThreshold === null ? <Unknown /> : `${rules.failureThreshold}번`],
    ["다시 알림 간격", secondsOr(rules.remindEverySeconds)],
    ["묶는 시간", secondsOr(rules.eventSuppressSeconds)],
    ["바퀴 간격", secondsOr(rules.roundIntervalSeconds)],
    ["요약 시각", summaryText(rules)],
    ["이 자리가 감시를 맡음", activeText(active)],
  ];
  return (
    <div className={styles.scroller}>
      <table className={styles.table}>
        <tbody>
          {rows.map(([title, value]) => (
            <tr key={title}><th scope="row">{title}</th><td>{value}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SettingsSections({ settings, edit }: { settings: AlertMonitorSettings; edit: EditState }) {
  return (
    <>
      <Section sectionKey="monitors" title="감시 대상">
        <RevisionHeading state={settings.revisionState} />
        <MonitorsBody monitors={settings.monitors} edit={edit} />
      </Section>
      <Section sectionKey="channels" title="채널">
        <ChannelsBody channels={settings.channels} />
      </Section>
      <Section sectionKey="rules" title="규칙">
        <RulesBody rules={settings.rules} active={settings.active} />
      </Section>
    </>
  );
}

export function AlertSettingsScreen({ screen }: { screen: AlertSettingsScreenData }) {
  const { settings, revisions } = screen;
  const edit = editStateOf(settings, revisions);
  return (
    <main className={styles.main}>
      <div className={parts.heading}>
        <h1 className={parts.title}>알림 설정</h1>
        <a className={styles.refresh} href={ALERT_SETTINGS_PATH}>지금 새로 고침</a>
      </div>
      {settings.ok
        ? <SettingsSections settings={settings.value} edit={edit} />
        : <p className={styles.failure} role="alert">{`알림 설정을 읽지 못했습니다 — ${settings.message}${FAILURE_HINTS[settings.reason] ?? ""}`}</p>}
      <Section sectionKey="test-send" title="시험 발송">
        <p className={styles.note}>설정된 채널마다 시험 알림을 한 번 보내고 채널마다의 성공 · 실패를 보입니다. 알림 서버는 30초에 한 번만 보냅니다.</p>
        <form method="post" action={ALERT_TEST_SEND_ACTION}>
          <button className={styles.submit} type="submit">시험 발송</button>
        </form>
      </Section>
      <Section sectionKey="monitor-add" title="감시 대상 더하기">
        <MonitorAddBody edit={edit} />
      </Section>
      <Section sectionKey="revisions" title="판의 기록">
        <RevisionsBody revisions={revisions} edit={edit} />
      </Section>
    </main>
  );
}
