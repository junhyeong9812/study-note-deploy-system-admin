/** 알림 설정 화면 — 받은 값만 그린다(서버 컴포넌트 · 스크립트 없음). 알림 서버를 부르지 않고, 서버 모듈 · 클라이언트 · 설정을 값으로 임포트하지 않는다.
 * 칸 넷(감시 대상 · 채널 · 규칙 · 시험 발송). 알림 서버가 준 글은 React 가 글로 그린다(태그가 되지 않는다).
 * 읽지 못하면 화면은 뜨고 까닭을 한 줄로(role=alert — 고정 사유와 확인할 설정의 이름만, 주소 · 비밀값 없음) · 아는 칸이 빠지거나 꼴이 다르면 그 칸만 "알 수 없음".
 * 시험 발송은 POST /api/alert-settings/test-send 로 스크립트 없이 보낸다(숨은 칸 · 확인 값 · 비밀번호 없음 — 보낸 사람은 서버가 정한다). */
import type { ReactNode } from "react";
import type { AlertChannel, AlertMonitor, AlertRules, AlertSettings } from "@/features/alert-settings/lib/alert-settings-client";
import type { AlertSettingsScreen as AlertSettingsScreenData } from "@/features/alert-settings/server/alert-settings-screen";
import type { UpstreamFailure } from "@/shared/lib/upstream-result";
import parts from "@/shared/ui/screen-parts.module.css";
import styles from "@/features/alert-settings/ui/AlertSettingsScreen.module.css";

const ALERT_SETTINGS_PATH = "/alert-settings";
const ALERT_TEST_SEND_ACTION = "/api/alert-settings/test-send";
const UNKNOWN = "알 수 없음";

/** 까닭 뒤에 붙이는 안내 — 확인할 설정의 이름만(값 · 주소는 싣지 않는다). */
const FAILURE_HINTS: Partial<Record<UpstreamFailure["reason"], string>> = {
  not_configured: " — 어드민 서버의 ALERT_SETTINGS_SECRET(알림 서버의 설정용 비밀값) · ALERT_URL 을 확인하세요",
  unauthorized: " — 알림 서버가 설정용 비밀값을 받지 않았습니다. 두 서버의 ALERT_SETTINGS_SECRET 이 같은지 확인하세요",
};

type SectionKey = "monitors" | "channels" | "rules" | "test-send";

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

function MonitorsBody({ monitors }: { monitors: AlertMonitor[] | null }) {
  if (monitors === null) return <p className={styles.unknown}>{`${UNKNOWN} — 알림 서버가 준 감시 대상의 꼴이 맞지 않습니다`}</p>;
  if (monitors.length === 0) return <p className={parts.empty}>감시 대상이 없습니다.</p>;
  return (
    <div className={styles.scroller}>
      <table className={styles.table}>
        <thead>
          <tr><th scope="col">이름</th><th scope="col">주소(가린 꼴)</th><th scope="col">정상의 기준</th></tr>
        </thead>
        <tbody>
          {monitors.map((monitor, index) => (
            <tr key={index}>
              <th scope="row">{textOr(monitor.name)}</th>
              <td className={styles.address}>{textOr(monitor.address)}</td>
              <td>{textOr(monitor.expect)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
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

function SettingsSections({ settings }: { settings: AlertSettings }) {
  return (
    <>
      <Section sectionKey="monitors" title="감시 대상">
        <MonitorsBody monitors={settings.monitors} />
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
  const { settings } = screen;
  return (
    <main className={styles.main}>
      <div className={parts.heading}>
        <h1 className={parts.title}>알림 설정</h1>
        <a className={styles.refresh} href={ALERT_SETTINGS_PATH}>지금 새로 고침</a>
      </div>
      {settings.ok
        ? <SettingsSections settings={settings.value} />
        : <p className={styles.failure} role="alert">{`알림 설정을 읽지 못했습니다 — ${settings.message}${FAILURE_HINTS[settings.reason] ?? ""}`}</p>}
      <Section sectionKey="test-send" title="시험 발송">
        <p className={styles.note}>설정된 채널마다 시험 알림을 한 번 보내고 채널마다의 성공 · 실패를 보입니다. 알림 서버는 모든 자리를 통틀어 30초에 한 번만 보냅니다.</p>
        <form method="post" action={ALERT_TEST_SEND_ACTION}>
          <button className={styles.submit} type="submit">시험 발송</button>
        </form>
      </Section>
    </main>
  );
}
