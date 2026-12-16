/** 감시의 출처 셋의 해석(신뢰 경계) — 관측 서버 `/watch/rules` · `/logs/stats` · 알림 서버 `/monitors` 의 응답을 서버 쪽 클라이언트(createTrafficWatchClient)로 읽고,
 * 그 결과를 지도의 사건(JSON)에 실어 브라우저의 해석(reduceTrafficMapStream)으로 다시 읽는다. 명세 traffic-map-flow 2절 task 03b ·
 * 4절 금지영역("받지 않은 값을 지어 그리지 않는다")에서 출발한다.
 * - 꼴이 틀리면 그 조회만 받지 못함이고 나머지 둘과 지도는 뜬다(칸마다 하나씩 틀리게).
 * - 서버 쪽과 브라우저 쪽이 같은 함수를 지난다 — 서버가 받은 값은 브라우저도 같은 값으로 받고, 서버가 받지 않을 꼴은 브라우저도 받지 않는다.
 * - 화면에 주소 · 비밀값 · 글자 규칙의 패턴이 실리지 않는다. */
import { describe, expect, it } from "vitest";
import { initialTrafficMapStreamState, reduceTrafficMapStream } from "@/features/traffic-map/lib/traffic-map-stream-state";
import { eventOf } from "@/features/traffic-map/lib/traffic-server-map-test-fakes";
import type { TrafficWatchSnapshot } from "@/features/traffic-map/lib/traffic-watch-sources";
import { notReceivedText } from "@/features/traffic-map/lib/traffic-watch-coverage";
import {
  LOG_PATTERN_MARKER, alertMonitorsData, envelope, observeLogStatsData, observeResourceRules, observeWatchRulesData, productionWatchContainers, readWatchSnapshot,
  watchViewOf, type WatchUpstream,
} from "@/features/traffic-map/lib/traffic-watch-test-fakes";
import { FAKE_ALERT_SECRET, FAKE_OBSERVE_SECRET, FORBIDDEN_IN_RESULTS, expectNoForbiddenText, jsonBody, textResponse } from "@/shared/lib/upstream-test-fakes";

const IPV4 = /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/;

type SourceName = keyof TrafficWatchSnapshot;

/** 출처마다 받았는가 — { rules, monitors, logHours } 의 ok. */
function receivedOf(snapshot: TrafficWatchSnapshot): Record<SourceName, boolean> {
  return { rules: snapshot.rules.ok, monitors: snapshot.monitors.ok, logHours: snapshot.logHours.ok };
}

/** 서버 쪽 결과를 지도의 사건으로 보내 브라우저가 읽은 감시의 몫 — 깨진 사건이면 null. */
function browserWatchOf(snapshot: TrafficWatchSnapshot): TrafficWatchSnapshot | null {
  const view = watchViewOf(productionWatchContainers(), snapshot);
  const state = reduceTrafficMapStream(initialTrafficMapStreamState(null), { type: "map", data: JSON.stringify(eventOf(view)) });
  if (state.brokenEvents > 0 || state.shown === null || !state.shown.map.ok) return null;
  return state.shown.map.value.watch;
}

const rulesWith = (overrides: Parameters<typeof observeWatchRulesData>[0]) => () => envelope(observeWatchRulesData(overrides));
const replaceRule = (rule: string, patch: Record<string, unknown>) => observeResourceRules().map((row) => (row.rule === rule ? { ...row, ...patch } : row));
const monitorsWith = (extra: Record<string, unknown>[]) => () => envelope({ ...alertMonitorsData(), monitors: [...(alertMonitorsData().monitors as unknown[]), ...extra] });

/** 한 칸씩 틀리게 — [이름, 틀리게 할 출처, 응답 처리기]. */
const MALFORMED: [string, SourceName, WatchUpstream][] = [
  ["/watch/rules 의 judging 이 글자", "rules", { rules: rulesWith({ judging: "true" }) }],
  ["/watch/rules 의 last_judged_at 이 시각이 아님", "rules", { rules: rulesWith({ lastJudgedAt: "어제" }) }],
  ["/watch/rules 의 threshold_pct 가 음수", "rules", { rules: rulesWith({ rules: replaceRule("memory", { threshold_pct: -5 }) }) }],
  ["/watch/rules 의 수치가 글자", "rules", { rules: rulesWith({ rules: replaceRule("restarts", { increase: "4" }) }) }],
  ["/watch/rules 의 rules 가 목록 아님", "rules", { rules: rulesWith({ rules: { memory: 90 } }) }],
  ["/watch/rules 의 규칙 이름이 꼴 밖", "rules", { rules: rulesWith({ rules: replaceRule("cpu", { rule: "CPU Usage!" }) }) }],
  ["/watch/rules 의 scope 가 모르는 낱말", "rules", { rules: rulesWith({ rules: replaceRule("cpu", { scope: "cluster" }) }) }],
  ["/watch/rules 의 무소식 대상 firing 이 글자", "rules", { rules: rulesWith({ services: [{ service: "backend", server: "ci-agent-158", threshold_ms: 600_000, firing: "no", since: null, last_received_at: null }] }) }],
  ["/watch/rules 의 무소식 대상 서비스 이름이 꼴 밖", "rules", { rules: rulesWith({ services: [{ service: "Back End", server: "ci-agent-158", threshold_ms: 600_000, firing: false, since: null, last_received_at: null }] }) }],
  ["/watch/rules 의 log_silent.all 이 객체가 아님", "rules", { rules: rulesWith({ all: "none" }) }],
  ["/watch/rules 의 봉투가 success false(200)", "rules", { rules: () => jsonBody({ success: false, data: observeWatchRulesData() }) }],
  ["/watch/rules 가 JSON 이 아님", "rules", { rules: () => textResponse("<html>gateway</html>") }],
  ["/monitors 의 상태가 모르는 낱말", "monitors", { monitors: monitorsWith([{ name: "edge-tls", status: "DEGRADED", down_since: "", reason: "" }]) }],
  ["/monitors 의 감시 이름이 규칙 밖", "monitors", { monitors: monitorsWith([{ name: "Edge TLS", status: "UP", down_since: "", reason: "" }]) }],
  ["/monitors 의 감시 이름이 41자", "monitors", { monitors: monitorsWith([{ name: "a".repeat(41), status: "UP", down_since: "", reason: "" }]) }],
  ["/monitors 의 같은 이름 두 번", "monitors", { monitors: monitorsWith([{ name: "front", status: "DOWN", down_since: "2026-11-25T04:00:00Z", reason: "" }]) }],
  ["/monitors 의 down_since 가 시각이 아님", "monitors", { monitors: monitorsWith([{ name: "edge-tls", status: "DOWN", down_since: "방금", reason: "" }]) }],
  ["/monitors 의 monitors 가 목록 아님", "monitors", { monitors: () => envelope({ monitors: {}, last_round_at: "", undelivered: 0 }) }],
  ["/logs/stats 의 count 가 음수", "logHours", { logs: () => envelope({ ...observeLogStatsData(), counts: [{ hour: "2026-11-25T03:00:00Z", service: "front", level: "info", count: -1 }] }) }],
  ["/logs/stats 의 hour 가 시각이 아님", "logHours", { logs: () => envelope({ ...observeLogStatsData(), counts: [{ hour: "03시", service: "front", level: "info", count: 1 }] }) }],
  ["/logs/stats 의 counts 가 목록 아님", "logHours", { logs: () => envelope({ ...observeLogStatsData(), counts: null }) }],
  ["/logs/stats 의 기간이 없음", "logHours", { logs: () => envelope({ counts: [] }) }],
];

describe("해석의 신뢰 경계 — 꼴이 틀리면 그 조회만 받지 못함이고 지도는 뜬다", () => {
  it("대조: 계약 그대로의 응답이면 셋 다 받는다", async () => {
    expect(receivedOf(await readWatchSnapshot())).toEqual({ rules: true, monitors: true, logHours: true });
  });

  it.each(MALFORMED)("%s — 그 조회만 받지 못함(unparseable) · 나머지는 받음 · 지도의 사건은 브라우저에서도 읽힌다", async (_label, broken, upstream) => {
    const snapshot = await readWatchSnapshot(upstream);
    expect(receivedOf(snapshot)).toEqual({ rules: broken !== "rules", monitors: broken !== "monitors", logHours: broken !== "logHours" });
    expect(snapshot[broken]).toEqual({ ok: false, reason: "unparseable", status: null });
    const browser = browserWatchOf(snapshot);
    expect(browser, "지도의 사건이 깨진 것으로 버려졌다").not.toBeNull();
    expect(browser).toEqual(snapshot);
  });

  it("HTTP 404(그 조회가 없는 옛 관측 서버) · 503 · 연결 실패 — 그 조회만 받지 못함과 까닭 · 상태", async () => {
    const snapshot = await readWatchSnapshot({
      rules: () => jsonBody({ success: false, error: { code: "not_found" } }, 404),
      monitors: () => jsonBody({ success: false, error: { code: "unavailable" } }, 503),
      logs: () => Promise.reject(new TypeError("fetch failed")),
    });
    expect(snapshot.rules).toEqual({ ok: false, reason: "bad_status", status: 404 });
    expect(snapshot.monitors).toEqual({ ok: false, reason: "unavailable", status: 503 });
    expect(snapshot.logHours).toEqual({ ok: false, reason: "unreachable", status: null });
    expect(notReceivedText(snapshot.rules)).toContain("404");
    expect(notReceivedText(snapshot.rules)).toMatch(/^받지 못함/);
    expect(browserWatchOf(snapshot)).toEqual(snapshot);
  });

  it("모르는 규칙 이름(gpu_temp) — 지도와 다른 두 출처는 그대로 · 그 이름은 아는 규칙으로 바뀌지 않는다", async () => {
    const snapshot = await readWatchSnapshot({ rules: rulesWith({ rules: [...observeResourceRules(), { rule: "gpu_temp", scope: "server", threshold_pct: 80 }] }) });
    expect(snapshot.monitors.ok && snapshot.logHours.ok).toBe(true);
    if (snapshot.rules.ok) expect(snapshot.rules.value.resourceRules.map((rule) => rule.rule).filter((rule) => rule === "gpu_temp")).toHaveLength(1);
    expect(browserWatchOf(snapshot)).toEqual(snapshot);
  });
});

describe("해석의 신뢰 경계 — 서버 쪽과 브라우저 쪽이 같은 함수를 지난다", () => {
  /** 서버가 받은 정상 값에 한 칸을 틀리게 넣은 사건 — 브라우저가 그 사건을 받지 않아야 한다(서버 쪽이 받지 않았을 꼴). */
  const tamperings: [string, (watch: Record<string, unknown>) => void][] = [
    ["규칙의 judging 이 글자", (watch) => { ((watch.rules as { value: { logSilent: Record<string, unknown> } }).value.logSilent).judging = "true"; }],
    ["규칙의 수치가 음수", (watch) => { ((watch.rules as { value: { resourceRules: { numbers: Record<string, unknown> }[] } }).value.resourceRules[2].numbers).threshold_pct = -1; }],
    ["감시의 상태가 모르는 낱말", (watch) => { ((watch.monitors as { value: Record<string, unknown>[] }).value[0]).status = "DEGRADED"; }],
    ["감시 이름이 규칙 밖", (watch) => { ((watch.monitors as { value: Record<string, unknown>[] }).value[0]).name = "Front App"; }],
    ["로그 통계의 시각이 아님", (watch) => { ((watch.logHours as { value: { services: Record<string, unknown>[] } }).value.services[0]).lastHourAt = "03시"; }],
    ["받지 못함의 까닭이 모르는 낱말", (watch) => { watch.rules = { ok: false, reason: "exploded", status: null }; }],
  ];

  it.each(tamperings)("%s — 서버의 결과로는 받는 값이 사건에서 틀리면 브라우저도 받지 않는다", async (_label, tamper) => {
    const snapshot = await readWatchSnapshot();
    const view = watchViewOf(productionWatchContainers(), snapshot);
    const event = JSON.parse(JSON.stringify(eventOf(view))) as { map: { value: { watch: Record<string, unknown> } } };
    // 대조: 손대지 않은 사건은 받는다
    const intact = reduceTrafficMapStream(initialTrafficMapStreamState(null), { type: "map", data: JSON.stringify(event) });
    expect(intact.brokenEvents).toBe(0);
    tamper(event.map.value.watch);
    const tampered = reduceTrafficMapStream(initialTrafficMapStreamState(null), { type: "map", data: JSON.stringify(event) });
    expect(tampered.brokenEvents).toBe(1);
  });
});

describe("해석의 신뢰 경계 — 화면에 주소 · 비밀값 · 글자 규칙의 패턴이 실리지 않는다", () => {
  it("감시의 까닭에 주소가 든 글 → 가려짐(서버 쪽과 브라우저 쪽 모두)", async () => {
    const reason = "connect to http://10.20.30.40:8080/health failed via 172.16.4.2:9000\nretrying";
    const snapshot = await readWatchSnapshot({ monitors: () => envelope(alertMonitorsData({ down: { backend: reason } })) });
    expect(snapshot.monitors.ok).toBe(true);
    if (!snapshot.monitors.ok) return;
    const backend = snapshot.monitors.value.find((monitor) => monitor.name === "backend")!;
    expect(backend.reason).not.toMatch(IPV4);
    expect(backend.reason).toContain("(주소)/health");
    expect(backend.reason).toContain("failed via");
    expect(backend.reason).not.toContain("\n");
    expect(JSON.stringify(browserWatchOf(snapshot))).not.toMatch(IPV4);
    // 대조: 주소가 없는 까닭은 그대로
    const plain = await readWatchSnapshot({ monitors: () => envelope(alertMonitorsData({ down: { backend: "status 503" } })) });
    expect(plain.monitors.ok && plain.monitors.value.find((monitor) => monitor.name === "backend")!.reason).toBe("status 503");
  });

  it("log_patterns 의 어떤 값도 패턴을 싣지 않는다(서버 쪽 결과 · 사건 어디에도)", async () => {
    const snapshot = await readWatchSnapshot();
    const view = watchViewOf(productionWatchContainers(), snapshot);
    const eventText = JSON.stringify(eventOf(view));
    expect(eventText).not.toContain(LOG_PATTERN_MARKER);
    // 대조: 같은 표식을 감시의 까닭에 넣으면 사건에 실린다(검사가 늘 통과하는 장치가 아니다)
    const carried = await readWatchSnapshot({ monitors: () => envelope(alertMonitorsData({ down: { front: LOG_PATTERN_MARKER } })) });
    expect(JSON.stringify(eventOf(watchViewOf(productionWatchContainers(), carried)))).toContain(LOG_PATTERN_MARKER);
  });

  it("비밀값 · 다른 서버의 주소 · 원문 표식이 결과에 없다(실패 본문에 섞여 와도)", async () => {
    const leaky = () => textResponse(`{"success":false,"error":{"code":"x","detail":"${FAKE_OBSERVE_SECRET} ${FAKE_ALERT_SECRET} http://observe.example.test:17000"}}`, 500);
    const snapshot = await readWatchSnapshot({ rules: leaky, monitors: leaky, logs: leaky });
    expect(receivedOf(snapshot)).toEqual({ rules: false, monitors: false, logHours: false });
    expectNoForbiddenText(snapshot, FORBIDDEN_IN_RESULTS);
    expectNoForbiddenText(await readWatchSnapshot(), FORBIDDEN_IN_RESULTS);
  });
});

describe("해석의 신뢰 경계 — 큰 응답", () => {
  it("감시 3,000 · 로그 통계 2,000 서비스 × 48 시간대 — 받고 지도의 사건이 브라우저에서도 읽힌다", async () => {
    const extra = Array.from({ length: 3_000 }, (_unused, index) => ({ name: `bulk-${String(index).padStart(4, "0")}`, status: index % 7 === 0 ? "DOWN" : "UP", down_since: "", reason: "x".repeat(200) }));
    const services = Array.from({ length: 2_000 }, (_unused, index) => `service-${index}`);
    const counts = services.flatMap((service) => Array.from({ length: 48 }, (_unused, hour) => ({
      hour: new Date(Date.UTC(2026, 10, 23, 4) + hour * 3_600_000).toISOString().replace(".000Z", "Z"), service, level: "info", count: 1,
    })));
    const snapshot = await readWatchSnapshot({
      monitors: () => envelope(alertMonitorsData({ extra })),
      logs: () => envelope({ counts, from: "2026-11-23T04:00:00Z", to: "2026-11-25T04:00:00Z" }),
    });
    expect(receivedOf(snapshot)).toEqual({ rules: true, monitors: true, logHours: true });
    if (!snapshot.monitors.ok || !snapshot.logHours.ok) return;
    expect(snapshot.monitors.value).toHaveLength(13 + 3_000);
    // 까닭은 120자로 잘린다
    expect(Math.max(...snapshot.monitors.value.map((monitor) => monitor.reason.length))).toBe(120);
    expect(snapshot.logHours.value.services).toHaveLength(2_000);
    expect(snapshot.logHours.value.services[0]).toMatchObject({ lastHourAt: "2026-11-25T03:00:00Z", count: 48 });
    expect(browserWatchOf(snapshot)).toEqual(snapshot);
  });

  it("큰 쓰레기 본문(2MB · JSON 아님) — 그 조회만 받지 못함", async () => {
    const snapshot = await readWatchSnapshot({ rules: () => textResponse("{".repeat(2_000_000)) });
    expect(receivedOf(snapshot)).toEqual({ rules: false, monitors: true, logHours: true });
  });
});
