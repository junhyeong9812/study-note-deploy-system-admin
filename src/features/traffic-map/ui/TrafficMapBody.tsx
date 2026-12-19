/** 통신 지도의 본문(상태 → 그림 · 표 · 알림) — 서버에서도 브라우저에서도 그린다(브라우저 조각 TrafficMapLive 아래에서만 그려진다 — 그림의 "헬스 확인 보기"만 훅을 쓴다).
 * 브라우저 조각이 닿는 파일이라 서버 모듈 · 클라이언트 · 설정 · fetch 를 값으로 가져오지 않는다. 시각은 KST(formatKoreanLogTime).
 * 모름과 0 을 가른다: 선의 요청 수 · 채움은 formatEdgeCount · completeness 로("아직 모름"은 0건이라 하지 않는다) · 수집이 밀린 서버 · 채우는 중인 선 ·
 * 읽지 못한 구간이 있는 서버는 글로(role=note) · 잃은 순번(그 서버의 누적 — 이 기간의 것인지 모른다)은 따로 한 줄 · 끊기면 "끊김 — 다시 붙는 중",
 * 다시 붙은 직후(새 지도 전)는 "다시 붙음 — 새 값을 기다리는 중", 둘 다 "아래 값은 <시각> 의 것입니다" · 깨진 사건의 수.
 * 그림(svg)의 선 · 화살촉 · 선 위의 글 · 상자 밖 마디는 꾸밈(aria-hidden — 선의 값과 수집 상태는 표 둘 "통신 선" · "수집 상태"로 읽는다).
 * 서버 상자는 이름 있는 묶음, 컨테이너 칩과 묶음의 머리는 읽히는 단추다 — 누르면(Enter · Space) 그림 옆에 감시의 자세히 보기(traffic-watch-coverage).
 * 그림은 서버 상자 ⊃ 서비스 묶음 ⊃ 컨테이너 칩(traffic-server-boxes · 자리는 traffic-figure-layout) — 선이 없는 기간에도 서버 상자는 그린다(컨테이너는 지금의 값이다).
 * 칩마다 감시의 갈래 넷의 표시(자원 지표 · 로그 · 통신 · 헬스 감시 — 칸마다 글자 하나: 색에만 기대지 않는다).
 * 의존의 선(⑬ T9d): 통신의 그림과 따로 "의존 연결" 절 안에 두 줄짜리 그림(윗줄 서비스 셋 — 그 기간의 통신과 무관하게 늘 · 아랫줄 의존 다섯 ·
 * 서비스 → 의존의 가는 짧은 점선 2 3 — 통신의 "덜 채워짐" 긴 점선 10 5 와 다르다)과 표 "의존 연결"(서비스 · 의존 · 상태 · 걸린 시간 · 까닭 · 확인한 때).
 * 지금의 상태다 — 고른 기간과 무관. 서비스가 준 detail 은 그리지 않는다(흐름에 없다). */
import { useEffect, useRef, useState } from "react";
import { formatKoreanLogTime } from "@/features/logs/ui/LogTable";
import logStyles from "@/features/logs/ui/LogSearchScreen.module.css";
import { TRAFFIC_MAP_RANGE_LABELS, type TrafficMapRange } from "@/features/traffic-map/lib/traffic-map-query";
import {
  DEPENDENCY_NAMES, type DependencyLine, type DependencyServiceName, type DependencyState, type DependencyUnknownReason,
} from "@/features/traffic-map/lib/dependency-lines";
import { isDependencyStale, type TrafficDependencyStreamState } from "@/features/traffic-map/lib/traffic-dependency-stream";
import type { TrafficMapStreamState } from "@/features/traffic-map/lib/traffic-map-stream-state";
import {
  formatEdgeCount, formatErrorRate, formatMilliseconds, formatQuantile, type EdgeCompleteness, type TrafficMapEdgeView, type TrafficMapView,
} from "@/features/traffic-map/lib/traffic-map-view";
import {
  BOX_NOTE_HEIGHT, GROUP_HEADER_HEIGHT, WATCH_MARK_GAP, WATCH_MARK_INSET, WATCH_MARK_SIZE, layoutTrafficFigure, serverBoxNotes, type TrafficFigureLayout,
} from "@/features/traffic-map/lib/traffic-figure-layout";
import {
  buildTrafficWatchCoverage, chipStateText, containerWatchDetails, containerWatchKey, containerWatchLabel, groupWatchDetails, notReceivedText,
  type ContainerWatch, type TrafficWatchCoverage, type WatchDetails, type WatchFacet, type WatchTone,
} from "@/features/traffic-map/lib/traffic-watch-coverage";
import type { WatchReceived } from "@/features/traffic-map/lib/traffic-watch-sources";
import {
  buildTrafficServerMap, type ContainerChipKind, type OutsideNodeKind, type ServerBox, type ServerMapLine, type ServerMapLineTone,
} from "@/features/traffic-map/lib/traffic-server-boxes";
import styles from "@/features/traffic-map/ui/TrafficMap.module.css";
import parts from "@/shared/ui/screen-parts.module.css";
import { UPSTREAM_FAILURE_MESSAGES, type UpstreamFailure } from "@/shared/lib/upstream-result";

export interface TrafficMapBodyProps {
  range: TrafficMapRange;
  state: TrafficMapStreamState;
  /** 의존의 선(⑬ T9d) — 없거나 값이 없으면 "의존 연결은 아직 확인하지 않았습니다". */
  dependencies?: TrafficDependencyStreamState;
  /** 낡음을 가르는 지금(밀리초) — 없으면 시각으로는 낡음을 가르지 않는다(연결 상태로만) */
  now?: number;
}

const CLASS_LABELS: Readonly<Record<TrafficMapEdgeView["trafficClass"], string>> = { request: "요청", health: "헬스", stream: "스트림" };
const COMPLETENESS_LABELS: Readonly<Record<EdgeCompleteness, string>> = { settled: "채워짐", filling: "덜 들어왔을 수 있음", unknown: "아직 모름" };

function failureText(failure: UpstreamFailure): string {
  return `${failure.message}${failure.status !== undefined ? ` · HTTP ${failure.status}` : ""}`;
}

function ConnectionStatus({ state }: { state: TrafficMapStreamState }) {
  const at = state.lastReceivedAt === null ? null : formatKoreanLogTime(state.lastReceivedAt);
  switch (state.connection) {
    case "connecting":
      return <p className={styles.status} role="status">{at === null ? "연결 중" : `연결 중 · 마지막 갱신 ${at}`}</p>;
    case "open":
      return <p className={`${styles.status} ${styles.statusLive}`} role="status">{at === null ? "실시간" : `실시간 · 마지막 갱신 ${at}`}</p>;
    case "reconnecting":
      return <p className={`${styles.status} ${styles.statusBroken}`} role="status">{at === null ? "끊김 — 다시 붙는 중" : `끊김 — 다시 붙는 중 · 마지막으로 받은 시각 ${at}`}</p>;
    case "reopened":
      return <p className={styles.status} role="status">{at === null ? "다시 붙음 — 새 값을 기다리는 중" : `다시 붙음 — 새 값을 기다리는 중 · 마지막으로 받은 시각 ${at}`}</p>;
    case "session_ended":
      return <p className={`${styles.status} ${styles.statusBroken}`} role="status">세션이 끝났습니다 — 다시 로그인하세요 <a href="/login">로그인</a></p>;
  }
}

/** 이름 — 규약의 목록 밖이면 곁에 "(목록 밖)"(글로). */
function TrafficName({ name, known }: { name: string; known: boolean }) {
  return <>{name}{!known && <span className={styles.outsideName}> (목록 밖)</span>}</>;
}

/** 선의 굵기(px) — 모델의 굵기 0~3. 헬스는 늘 가장 가늘다. */
const LINE_STROKE_WIDTHS = [1.5, 2.75, 4.25, 6] as const;
/** 덜 채워진 선(채우는 중 · 아직 모름) — 긴 점선(의존 연결의 짧은 점선 2 3 과 다르다). */
const INCOMPLETE_DASH = "10 5";
const LINE_TONE_CLASSES: Readonly<Record<ServerMapLineTone, string>> = { normal: styles.edgeNormal, warning: styles.edgeWarning, danger: styles.edgeDanger };
const CHIP_KIND_CLASSES: Readonly<Record<ContainerChipKind, string>> = {
  running: styles.chipRunning, idle_slot: styles.chipIdle, stopped: styles.chipStopped, unknown: styles.chipUnknown,
};
const OUTSIDE_NODE_NOTES: Readonly<Record<OutsideNodeKind, string | null>> = { entry: null, ambiguous_server: "서버를 가르지 못함", unknown_server: "서버를 모름" };
const ARROW_TONES = ["normal", "warning", "danger", "health"] as const;

function arrowId(line: ServerMapLine): string {
  return `traffic-arrow-${line.trafficClass === "health" ? "health" : line.tone}`;
}

/** 상자 머리의 낡음 — 오래된 값이면 "N분 전 값" · 자원 지표가 낡음을 주지 않았으면 "값의 낡음을 모름"(칩이 회색인 까닭) · 그 밖은 없음. */
function staleText(box: ServerBox): string | null {
  if (box.stale) return box.staleMinutes === null ? "오래된 값" : `${box.staleMinutes}분 전 값`;
  return box.freshnessUnknown ? "값의 낡음을 모름" : null;
}

/** 칩을 누르면 여는 자세히 보기의 대상 — 칩(컨테이너) 하나 · 서비스 묶음 하나. */
type WatchSelection = { kind: "chip"; server: string; name: string } | { kind: "group"; server: string; groupKey: string };

function selectionKey(selection: WatchSelection): string {
  return selection.kind === "chip" ? `chip:${containerWatchKey(selection.server, selection.name)}` : `group:${selection.groupKey}`;
}

const WATCH_TONE_CLASSES: Readonly<Record<WatchTone, string>> = {
  ok: styles.watchMarkOk, problem: styles.watchMarkProblem, neutral: styles.watchMarkNeutral, unknown: styles.watchMarkUnknown,
};
const WATCH_VALUE_TONE_CLASSES: Readonly<Record<WatchTone, string>> = {
  ok: styles.watchValueOk, problem: styles.watchValueProblem, neutral: styles.watchValueNeutral, unknown: styles.watchValueUnknown,
};
const WATCH_GLYPH_TONE_CLASSES: Readonly<Record<WatchTone, string>> = {
  ok: styles.watchGlyphOk, problem: styles.watchGlyphProblem, neutral: styles.watchGlyphNeutral, unknown: styles.watchGlyphUnknown,
};
const WATCH_PANEL_ID = "traffic-watch-panel";

/** 칩 오른쪽의 감시의 표시 — 갈래 넷(자원 · 로그 · 통신 · 헬스)의 칸에 글자 하나씩(모양으로도 갈린다). 자원 지표뿐인 컨테이너는 뒤의 세 칸 대신 "자원뿐". */
function WatchMarks({ watch, right, top }: { watch: ContainerWatch; right: number; top: number }) {
  const cellX = (index: number) => right - WATCH_MARK_INSET - (4 - index) * WATCH_MARK_SIZE - (3 - index) * WATCH_MARK_GAP;
  const cell = (facet: WatchFacet, index: number) => (
    <g key={facet.facet} data-watch-facet={facet.facet} data-watch-tone={facet.tone}>
      <rect className={`${styles.watchMark} ${WATCH_TONE_CLASSES[facet.tone]}`} x={cellX(index)} y={top} width={WATCH_MARK_SIZE} height={WATCH_MARK_SIZE} rx={3} />
      <text className={`${styles.watchGlyph} ${WATCH_GLYPH_TONE_CLASSES[facet.tone]}`} x={cellX(index) + WATCH_MARK_SIZE / 2} y={top + WATCH_MARK_SIZE / 2}>{facet.glyph}</text>
    </g>
  );
  if (!watch.onlyResource) return <>{watch.facets.map(cell)}</>;
  const wideX = cellX(1);
  const wideWidth = 3 * WATCH_MARK_SIZE + 2 * WATCH_MARK_GAP;
  return (
    <>
      {cell(watch.facets[0], 0)}
      <g data-watch-gap="">
        <rect className={`${styles.watchMark} ${styles.watchMarkGap}`} x={wideX} y={top} width={wideWidth} height={WATCH_MARK_SIZE} rx={3} />
        <text className={styles.watchGapText} x={wideX + wideWidth / 2} y={top + WATCH_MARK_SIZE / 2}>자원뿐</text>
      </g>
    </>
  );
}

/** 단추 꼴의 svg 조각 — Enter · Space 로도 연다(Space 는 쪽을 내리지 않게). */
function activationKeys(open: () => void) {
  return (event: React.KeyboardEvent) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      open();
    }
  };
}

/** 그림: 서버 상자 ⊃ 서비스 묶음 ⊃ 컨테이너 칩 · 상자 밖 마디(바깥 · 엣지 · 서버를 정하지 못한 이름) · 묶음 사이의 선(굵기 = 요청 수 · 색 = 오류율 ·
 * 덜 채워진 선은 긴 점선 · 선 위의 글은 표와 같은 꼴). 선 · 화살촉 · 선 위의 글 · 상자 밖 마디는 꾸밈(aria-hidden — 같은 값은 아래 표에 있다).
 * 서버 상자는 이름 있는 묶음(role=group — 이름에 낡음 · 규칙 발화), 칩과 묶음의 머리는 읽히는 단추(Tab 으로 닿고 Enter · Space 로 자세히 보기를 연다 —
 * 이름에 컨테이너 · 상태 · 감시의 요약). 테스트 · 도구가 잡도록 data 속성을 둔다. */
function TrafficServerFigure({ layout, coverage, selectedKey, onOpen }: {
  layout: TrafficFigureLayout; coverage: TrafficWatchCoverage; selectedKey: string | null; onOpen: (selection: WatchSelection) => void;
}) {
  return (
    <div className={styles.figureScroller} tabIndex={0} role="region" aria-label="통신 그림">
      <svg className={styles.figure} data-traffic-figure="" width={layout.width} height={layout.height} viewBox={`0 0 ${layout.width} ${layout.height}`}
        role="group" aria-label="서버 상자 · 서비스 묶음 · 컨테이너 — 칩이나 묶음을 누르면 감시를 자세히 봅니다" focusable="false">
        <defs aria-hidden="true">
          {ARROW_TONES.map((tone) => (
            <marker key={tone} id={`traffic-arrow-${tone}`} viewBox="0 0 10 10" refX="10" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto">
              <path className={styles[`arrow_${tone}`]} d="M 0 0 L 10 5 L 0 10 z" />
            </marker>
          ))}
        </defs>
        {layout.boxes.map(({ box, x, y, width, height, groups }) => {
          const notes = serverBoxNotes(box);
          const boxName = [box.label, staleText(box), ...notes.map((note) => note.text)].filter((part) => part !== null).join(" · ");
          return (
            <g key={box.server} data-server-box={box.server} data-server-stale={box.stale ? "true" : box.freshnessUnknown ? "unknown" : "false"}
              className={box.stale ? styles.serverBoxStale : undefined} role="group" aria-label={boxName}>
              <rect className={styles.serverBox} x={x} y={y} width={width} height={height} rx={10} aria-hidden="true" />
              <text className={styles.serverName} x={x + 12} y={y + 19} aria-hidden="true">{box.label}</text>
              {staleText(box) !== null && <text className={styles.serverStale} x={x + width - 12} y={y + 19} textAnchor="end" aria-hidden="true">{staleText(box)}</text>}
              {notes.map((note, index) => (
                <text key={note.kind} className={note.kind === "unreadable" ? styles.unreadableText : styles.ruleFiringText} data-server-note={note.kind}
                  x={x + 12} y={y + 38 + index * BOX_NOTE_HEIGHT} aria-hidden="true">{note.text}</text>
              ))}
              {groups.length === 0 && (
                <text className={styles.groupEmpty} x={x + 12} y={y + 42 + notes.length * BOX_NOTE_HEIGHT}>
                  {box.containersKnown ? "컨테이너 없음" : "컨테이너 정보 없음"}
                </text>
              )}
              {groups.map(({ group, x: groupX, y: groupY, width: groupWidth, height: groupHeight, chips }) => {
                const groupSelection: WatchSelection = { kind: "group", server: box.server, groupKey: group.key };
                const groupOpen = () => onOpen(groupSelection);
                const groupSelected = selectedKey === selectionKey(groupSelection);
                return (
                  <g key={group.key} data-service-group={group.key} data-service={group.service ?? ""}>
                    <rect className={group.service === null ? styles.groupOther : styles.group} x={groupX} y={groupY} width={groupWidth} height={groupHeight} rx={6} aria-hidden="true" />
                    <g className={styles.watchButton} role="button" tabIndex={0} data-watch-key={selectionKey(groupSelection)}
                      aria-label={`${group.service ?? "그 밖"} 묶음 — 감시 자세히 보기`} aria-expanded={groupSelected} aria-controls={groupSelected ? WATCH_PANEL_ID : undefined}
                      onClick={groupOpen} onKeyDown={activationKeys(groupOpen)}>
                      <rect className={`${styles.groupHeader} ${groupSelected ? styles.watchSelected : ""}`} x={groupX + 2} y={groupY + 2} width={groupWidth - 4} height={GROUP_HEADER_HEIGHT - 4} rx={4} />
                      <text className={styles.groupName} x={groupX + 8} y={groupY + 16}>{group.service ?? "그 밖"}</text>
                    </g>
                    {group.containers === null && <text className={styles.groupEmpty} x={groupX + 8} y={groupY + 37}>컨테이너 정보 없음</text>}
                    {chips.map(({ chip, x: chipX, y: chipY, width: chipWidth, height: chipHeight, text, fullText }) => {
                      const watch = coverage.containers.get(containerWatchKey(box.server, chip.name)) ?? null;
                      const chipSelection: WatchSelection = { kind: "chip", server: box.server, name: chip.name };
                      const chipOpen = () => onOpen(chipSelection);
                      const chipSelected = selectedKey === selectionKey(chipSelection);
                      return (
                        <g key={chip.name} data-container={chip.name} data-container-kind={chip.kind} data-container-state={chip.state ?? ""}
                          data-container-unreadable={chip.unreadable ? "true" : "false"} data-watch-only-resource={watch?.onlyResource ? "true" : "false"}
                          data-watch-key={selectionKey(chipSelection)} className={styles.watchButton} role="button" tabIndex={0}
                          aria-label={watch === null ? `${chip.name} — ${chipStateText(chip)}` : containerWatchLabel(chipStateText(chip), watch)}
                          aria-expanded={chipSelected} aria-controls={chipSelected ? WATCH_PANEL_ID : undefined} onClick={chipOpen} onKeyDown={activationKeys(chipOpen)}>
                          <rect className={`${styles.chip} ${CHIP_KIND_CLASSES[chip.kind]} ${watch?.onlyResource ? styles.chipGap : ""} ${chipSelected ? styles.watchSelected : ""}`}
                            x={chipX} y={chipY} width={chipWidth} height={chipHeight} rx={4} {...(chip.kind === "idle_slot" ? { strokeDasharray: "3 2" } : {})} />
                          <text className={`${styles.chipText} ${chip.unreadable ? styles.chipTextUnreadable : ""}`} x={chipX + 6} y={chipY + chipHeight / 2}>
                            {text !== fullText && <title>{fullText}</title>}
                            {text}
                          </text>
                          {watch !== null && <WatchMarks watch={watch} right={chipX + chipWidth} top={chipY + (chipHeight - WATCH_MARK_SIZE) / 2} />}
                        </g>
                      );
                    })}
                  </g>
                );
              })}
            </g>
          );
        })}
        <g aria-hidden="true">
          {layout.outsideNodes.map(({ node, x, y, width, height }) => (
            <g key={node.key} data-outside-node={node.key} data-outside-kind={node.kind}>
              <rect className={node.kind === "entry" ? styles.outsideNode : styles.outsideNodeUnknown} x={x} y={y} width={width} height={height} rx={14} />
              <text className={styles.outsideNodeName} x={x + 12} y={y + 18}>{node.name}</text>
              {OUTSIDE_NODE_NOTES[node.kind] !== null && <text className={styles.outsideNote} x={x + 12} y={y + 32}>{OUTSIDE_NODE_NOTES[node.kind]}</text>}
            </g>
          ))}
          {layout.lines.map(({ line, d }) => {
            const incomplete = line.completeness !== "settled";
            return (
              <path key={line.key} d={d} data-edge={line.edgeKey} data-edge-server={line.server ?? ""} data-line-from={line.from.key} data-line-to={line.to.key}
                data-line-tone={line.tone} data-line-weight={line.weight} data-line-class={line.trafficClass}
                className={`${styles.edge} ${line.trafficClass === "health" ? styles.edgeHealth : LINE_TONE_CLASSES[line.tone]}`}
                strokeWidth={LINE_STROKE_WIDTHS[line.weight]} {...(incomplete ? { strokeDasharray: INCOMPLETE_DASH } : {})} markerEnd={`url(#${arrowId(line)})`} />
            );
          })}
          {layout.lines.map(({ line, label }) => label !== null && (
            <text key={`${line.key}:label`} className={styles.lineLabel} data-line-label={line.key} x={label.x} y={label.y} textAnchor={label.anchor}>
              {label.lines.map((text, index) => <tspan key={index} x={label.x} dy={index === 0 ? 0 : 12}>{text}</tspan>)}
            </text>
          ))}
        </g>
      </svg>
    </div>
  );
}

/** 자세히 보기의 패널(그림 옆 — 새 쪽으로 가지 않는다) — 읽히는 영역(제목 · 닫기 단추). 열리면 제목으로 포커스를 옮긴다. */
function TrafficWatchPanel({ details, onClose }: { details: WatchDetails | null; onClose: () => void }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const title = details?.title ?? "지금 지도에 없음";
  useEffect(() => { headingRef.current?.focus(); }, [title]);
  return (
    <section className={styles.watchPanel} id={WATCH_PANEL_ID} role="region" aria-labelledby={`${WATCH_PANEL_ID}-title`} data-watch-panel="">
      <div className={styles.watchPanelHead}>
        <h3 className={styles.watchPanelTitle} id={`${WATCH_PANEL_ID}-title`} tabIndex={-1} ref={headingRef}>{title}</h3>
        <button type="button" className={styles.watchClose} onClick={onClose}>닫기</button>
      </div>
      {details === null ? <p className={styles.meta}>고른 것이 이번 지도에 없습니다 — 컨테이너가 사라졌거나 값을 받지 못했습니다</p> : (
        <>
          {details.sections.map((section) => (
            <div key={section.title} className={styles.watchSection}>
              <h4 className={styles.watchSectionTitle}>{section.title}</h4>
              <dl className={styles.watchRows}>
                {section.rows.map((row, index) => (
                  <div key={`${row.label}:${index}`} className={styles.watchRow} data-watch-row={row.label} data-watch-tone={row.tone ?? ""}>
                    <dt>{row.label}</dt>
                    <dd className={row.tone === undefined ? undefined : WATCH_VALUE_TONE_CLASSES[row.tone]}>{row.value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
          <p className={styles.watchLinks}>{details.links.map((link) => <a key={link.label} href={link.href}>{link.label}</a>)}</p>
        </>
      )}
    </section>
  );
}

/** 감시의 출처마다 받지 못한 까닭 · 로그 무소식 판정의 보류(감시하는 대상이 있을 때만) · 전체 무소식 감시의 발화(판정이 지금의 사실일 때) · 컨테이너와 잇지 못한 감시 — 글로(role=note). */
function WatchNotes({ view, coverage }: { view: TrafficMapView; coverage: TrafficWatchCoverage }) {
  const { rules, monitors, logHours } = view.watch;
  const sources: [string, WatchReceived<unknown>][] = [
    ["감시 규칙(관측 서버)", rules], ["헬스 감시(알림 서버)", monitors], ["로그의 시 단위 통계(관측 서버)", logHours],
  ];
  return (
    <>
      {sources.filter(([, received]) => !received.ok).map(([name, received]) => (
        <p key={name} className={styles.note} role="note" data-watch-source-failure={name}>{`${name}: ${notReceivedText(received)} — 그 갈래는 "받지 못함"(?)으로 보입니다`}</p>
      ))}
      {rules.ok && coverage.logJudgedNow === false && (rules.value.logSilent.services.length > 0 || rules.value.logSilent.all !== null) && (
        <p className={styles.note} role="note">
          {`로그 무소식 감시의 판정이 보류 중입니다 — 마지막 판정 ${rules.value.logSilent.lastJudgedAt === null ? "없음" : formatKoreanLogTime(rules.value.logSilent.lastJudgedAt)} · 발화는 지금의 사실로 보이지 않습니다`}
        </p>
      )}
      {coverage.logAllSilentFiring !== null && (
        <p className={styles.note} role="note">
          {`전체 로그 무소식 감시가 발화 중입니다 — ${coverage.logAllSilentFiring.since === null ? "시작 시각 없음" : `${formatKoreanLogTime(coverage.logAllSilentFiring.since)}부터`}`}
        </p>
      )}
      {coverage.unmatchedMonitors.length > 0 && (
        <div className={styles.note} role="note" data-unmatched-monitors="">
          <p>컨테이너와 잇지 못한 감시:</p>
          <ul className={styles.unmatchedList}>
            {coverage.unmatchedMonitors.map(({ monitor, why }) => (
              <li key={monitor.name} data-unmatched-monitor={monitor.name}>
                {`${monitor.name} — ${monitor.status === "UP" ? "정상" : monitor.status === "DOWN" ? "장애" : "확인 전"} · ${why === "not_in_table" ? "어느 컨테이너를 보는지 표에 없음" : "보는 컨테이너가 지금 지도에 없음"}`}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

/** 그림과 그 둘레의 글 — 헬스 확인의 선은 기본으로 숨기고("헬스 확인 보기"를 켜면 흐리게, 글 없이) 숨긴 수를 알린다 · 컨테이너를 받지 못함 · 옛 관측 서버 · 컨테이너의 시각 ·
 * 감시의 출처를 받지 못함 · 컨테이너와 잇지 못한 감시. 칩이나 묶음을 누르면 그림 옆에 자세히 보기(Esc 나 닫기로 닫고 포커스는 누른 칩으로 돌아간다).
 * referenceAt 은 그 지도를 받은 시각(로그의 "최근" · 판정의 나이를 그때로 잰다). */
function TrafficServerMapSection({ view, referenceAt, dependencyLines }: { view: TrafficMapView; referenceAt: string; dependencyLines: readonly DependencyLine[] | null }) {
  const [showHealth, setShowHealth] = useState(false);
  const [selected, setSelected] = useState<WatchSelection | null>(null);
  const figureRef = useRef<HTMLDivElement>(null);
  const map = buildTrafficServerMap(view);
  const coverage = buildTrafficWatchCoverage(map, view, referenceAt);
  const healthCount = map.lines.filter((line) => line.trafficClass === "health").length;
  const visible = showHealth ? map.lines : map.lines.filter((line) => line.trafficClass !== "health");
  const layout = layoutTrafficFigure(map, visible);
  const close = () => {
    if (selected === null) return;
    const key = selectionKey(selected);
    setSelected(null);
    figureRef.current?.querySelector<SVGGElement>(`[data-watch-key="${key}"]`)?.focus();
  };
  let details: WatchDetails | null = null;
  if (selected !== null) {
    const box = map.boxes.find((candidate) => candidate.server === selected.server);
    if (box !== undefined && selected.kind === "chip") {
      const chip = box.groups.flatMap((group) => group.containers ?? []).find((candidate) => candidate.name === selected.name);
      details = chip === undefined ? null : containerWatchDetails({ view, box, chip, coverage, dependencies: dependencyLines });
    } else if (box !== undefined && selected.kind === "group") {
      const group = box.groups.find((candidate) => candidate.key === selected.groupKey);
      details = group === undefined ? null : groupWatchDetails({ view, box, group, coverage });
    }
  }
  return (
    <>
      {map.containersFailure !== null && (
        <p className={styles.note} role="note">
          {`컨테이너 정보를 받지 못함 — 관측 서버의 자원 지표: ${UPSTREAM_FAILURE_MESSAGES[map.containersFailure]} · 서버 상자와 서비스는 이름의 표로 그렸습니다`}
        </p>
      )}
      {map.byServerMissing && view.edges.length > 0 && (
        <p className={styles.note} role="note">
          {`관측 서버가 선마다 받은 서버를 주지 않습니다(옛 판) — 받는 쪽의 서버는 이름으로 정했습니다${map.mergedServices.length > 0
            ? ` · 여러 서버에 있는 ${map.mergedServices.join(", ")} 의 선은 서버마다 나누지 않고 한 곳으로 그렸습니다` : ""}`}
        </p>
      )}
      <WatchNotes view={view} coverage={coverage} />
      {healthCount > 0 && (
        <p className={styles.figureControls}>
          <label className={styles.healthToggle}>
            <input type="checkbox" checked={showHealth} onChange={(event) => setShowHealth(event.target.checked)} /> 헬스 확인 보기
          </label>
          {!showHealth && <span className={styles.meta}>{` 헬스 확인의 선 ${healthCount}개는 숨김`}</span>}
        </p>
      )}
      <div className={styles.figureWithPanel} ref={figureRef} onKeyDown={(event) => { if (event.key === "Escape" && selected !== null) { event.preventDefault(); close(); } }}>
        <TrafficServerFigure layout={layout} coverage={coverage} selectedKey={selected === null ? null : selectionKey(selected)} onOpen={setSelected} />
        {selected !== null && <TrafficWatchPanel details={details} onClose={close} />}
      </div>
      <p className={styles.meta}>굵기 = 요청 수 · 색 = 오류율(주의: 0 초과 · 문제: 5% 이상) · 긴 점선 = 덜 채워짐 · 흐린 점선 칩 = 블루/그린의 쉬는 자리 · 빨간 칩 = 멈춤</p>
      <p className={styles.meta}>
        칩 오른쪽의 네 칸 = 자원 지표 · 로그 · 통신 · 헬스 감시 — ✓ 들어옴 · 읽음 · 직 / 구 / 간 헬스 감시 직접 / 구성 요소로 직접 / 간접(정상) · 엣 엣지 감시자만 봄(상태 모름) · 활 활성 자리만 · – 대상 아님 · 조 조용함(무소식 감시 대상 아님) · 드 드물게 보냄(최근에 없음 — 보내는 길이 끊긴 것과 가르지 못함 · 규칙을 받았고 전체 무소식 감시가 설정되지 않았거나 지금 판정이 발화 아님일 때만) · ✕ 안 들어옴 · 못 읽음 · 장애 · ! 규칙 발화 · … 오래됨 · 밀림 · ? 받지 못함 · 「자원뿐」 = 자원 지표 말고는 감시가 없음
      </p>
      {map.containersAt !== null && <p className={styles.meta}>{`컨테이너는 ${formatKoreanLogTime(map.containersAt)} 의 값입니다 — 고른 기간과 무관합니다`}</p>}
    </>
  );
}

function EdgeTable({ view }: { view: TrafficMapView }) {
  return (
    <div className={logStyles.scroller} tabIndex={0} role="region" aria-label="통신 선 표">
      <table className={`${logStyles.table} ${styles.table}`} aria-label="통신 선">
        <thead>
          <tr>
            <th scope="col">부른 쪽</th>
            <th scope="col">받는 쪽</th>
            <th scope="col">갈래</th>
            <th scope="col">요청</th>
            <th scope="col">오류 비율</th>
            <th scope="col">중앙값</th>
            <th scope="col">95%</th>
            <th scope="col">가장 긴</th>
            <th scope="col">채움</th>
          </tr>
        </thead>
        <tbody>
          {view.edges.map((edge) => (
            <tr key={`${edge.caller}→${edge.service}:${edge.trafficClass}`}>
              <th scope="row"><TrafficName name={edge.caller} known={edge.callerKnown} /></th>
              <td><TrafficName name={edge.service} known={edge.serviceKnown} /></td>
              <td>{CLASS_LABELS[edge.trafficClass]}</td>
              <td>{formatEdgeCount(edge)}</td>
              <td>{formatErrorRate(edge.errorRate)}</td>
              <td>{formatQuantile(edge.p50)}</td>
              <td>{formatQuantile(edge.p95)}</td>
              <td>{formatMilliseconds(edge.maxMilliseconds)}</td>
              <td>{COMPLETENESS_LABELS[edge.completeness]}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 읽지 못한 구간 — 없으면 "없음", 셋까지 쉼표로, 넷부터는 앞의 셋 + " 외 n개"(주소 꼴은 view 가 이미 가렸다). */
const MISSING_SHOWN = 3;
function missingText(missing: readonly string[]): string {
  if (missing.length === 0) return "없음";
  const shown = missing.slice(0, MISSING_SHOWN).join(", ");
  return missing.length > MISSING_SHOWN ? `${shown} 외 ${missing.length - MISSING_SHOWN}개` : shown;
}

function ServerTable({ view }: { view: TrafficMapView }) {
  return (
    <div className={logStyles.scroller} tabIndex={0} role="region" aria-label="수집 상태 표">
      <table className={`${logStyles.table} ${styles.table}`} aria-label="수집 상태">
        <thead>
          <tr>
            <th scope="col">서버</th>
            <th scope="col">읽기 진도</th>
            <th scope="col">수신</th>
            <th scope="col">잃은 순번</th>
            <th scope="col">읽지 못한 구간</th>
            <th scope="col">버린 요청별 줄</th>
          </tr>
        </thead>
        <tbody>
          {view.servers.map((server) => (
            <tr key={server.server}>
              <th scope="row">{server.server}</th>
              <td>{server.readProgressAt === null ? "아직 없음" : formatKoreanLogTime(server.readProgressAt)}</td>
              <td>{server.receiveDelayed ? "수신 지연" : server.readProgressAt === null ? "진도 없음" : "정상"}</td>
              <td>{`${server.sequenceGaps}개`}</td>
              <td>{missingText(server.missing)}</td>
              <td>{`${server.requestsDropped + server.requestsRejected}줄`}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const DEPENDENCY_LINE_CLASSES: Readonly<Record<DependencyState, string>> = {
  up: styles.dependencyLineUp, down: styles.dependencyLineDown, unknown: styles.dependencyLineUnknown,
};

/** 의존의 그림의 크기(viewBox 의 단위) — 아랫줄 다섯 칸 · 윗줄 서비스 셋. 가장 긴 이름(elasticsearch 13자 · llm-wrapper 11자)이 글자 15 로 상자에 든다. */
const DEPENDENCY_FIGURE_WIDTH = 580;
const DEPENDENCY_FIGURE_HEIGHT = 170;
const DEPENDENCY_BOX_WIDTH = 108;
const SERVICE_BOX_WIDTH = 116;
const DEPENDENCY_BOX_HEIGHT = 30;
const SERVICE_ROW_TOP = 10;
const DEPENDENCY_ROW_TOP = 130;
/** 윗줄의 차례와 가운데(x) — backend · observe · llm-wrapper(선의 엇갈림이 가장 적다: backend→postgres 와 observe→redis 의 한 번은 피할 수 없다). */
const SERVICE_CENTERS: readonly (readonly [DependencyServiceName, number])[] = [["backend", 150], ["observe", 330], ["llm-wrapper", 490]];
/** 아랫줄 — 의존 다섯(닫힌 표의 차례)이 같은 너비의 칸 하나씩. */
const DEPENDENCY_SLOT_WIDTH = DEPENDENCY_FIGURE_WIDTH / DEPENDENCY_NAMES.length;

/** 의존의 그림(꾸밈 — 같은 값은 표에 있다): 윗줄 서비스 셋은 늘 그린다(그 기간의 통신과 무관) · 아랫줄 의존 다섯 · 선은 서비스 상자의 아래 가운데 → 의존 상자의 위 가운데. */
function DependencyFigure({ lines }: { lines: readonly DependencyLine[] }) {
  const serviceCenter = new Map(SERVICE_CENTERS);
  const dependencyCenter = new Map(DEPENDENCY_NAMES.map((name, index) => [name, DEPENDENCY_SLOT_WIDTH * (index + 0.5)] as const));
  const box = (center: number, top: number, width: number) => ({ x: center - width / 2, y: top, width, height: DEPENDENCY_BOX_HEIGHT });
  return (
    <svg className={styles.dependencyFigure} data-dependency-figure="" viewBox={`0 0 ${DEPENDENCY_FIGURE_WIDTH} ${DEPENDENCY_FIGURE_HEIGHT}`}
      aria-hidden="true" focusable="false">
      {lines.map((line) => {
        const key = `${line.service}→${line.dependency}`;
        return (
          <line key={key} data-dependency-line={key} data-dependency-state={line.state}
            className={`${styles.dependencyLine} ${DEPENDENCY_LINE_CLASSES[line.state]}`} strokeDasharray="2 3"
            x1={serviceCenter.get(line.service)} y1={SERVICE_ROW_TOP + DEPENDENCY_BOX_HEIGHT}
            x2={dependencyCenter.get(line.dependency)} y2={DEPENDENCY_ROW_TOP} />
        );
      })}
      {SERVICE_CENTERS.map(([service, center]) => (
        <g key={service} data-dependency-service={service}>
          <rect className={styles.dependencyService} {...box(center, SERVICE_ROW_TOP, SERVICE_BOX_WIDTH)} rx={6} />
          <text className={styles.dependencyName} x={center} y={SERVICE_ROW_TOP + DEPENDENCY_BOX_HEIGHT / 2}>{service}</text>
        </g>
      ))}
      {DEPENDENCY_NAMES.map((name) => {
        const center = dependencyCenter.get(name)!;
        return (
          <g key={name} data-dependency-node={name}>
            <rect className={styles.dependencyNode} {...box(center, DEPENDENCY_ROW_TOP, DEPENDENCY_BOX_WIDTH)} rx={6} />
            <text className={styles.dependencyName} x={center} y={DEPENDENCY_ROW_TOP + DEPENDENCY_BOX_HEIGHT / 2}>{name}</text>
          </g>
        );
      })}
    </svg>
  );
}

const DEPENDENCY_STATE_LABELS: Readonly<Record<DependencyState, string>> = { up: "연결됨", down: "끊김", unknown: "모름" };
const DEPENDENCY_REASON_LABELS: Readonly<Record<DependencyUnknownReason, string>> = {
  not_configured: "설정 없음", unreachable: "닿지 않음", timeout: "닿지 않음(4초 초과)", unparseable: "읽을 수 없는 답(옛 판일 수 있음)", not_reported: "알리지 않음",
};

function DependencyTable({ lines, checkedAt }: { lines: readonly DependencyLine[]; checkedAt: string }) {
  const at = formatKoreanLogTime(checkedAt);
  return (
    <div className={logStyles.scroller} tabIndex={0} role="region" aria-label="의존 연결 표">
      <table className={`${logStyles.table} ${styles.table}`} aria-label="의존 연결">
        <thead>
          <tr>
            <th scope="col">서비스</th>
            <th scope="col">의존</th>
            <th scope="col">상태</th>
            <th scope="col">걸린 시간</th>
            <th scope="col">까닭</th>
            <th scope="col">확인한 때</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr key={`${line.service}→${line.dependency}`}>
              <th scope="row">{line.service}</th>
              <td>{line.dependency}</td>
              <td>{DEPENDENCY_STATE_LABELS[line.state]}</td>
              <td>{formatMilliseconds(line.tookMs)}</td>
              <td>{line.reason === null ? "—" : DEPENDENCY_REASON_LABELS[line.reason]}</td>
              <td>{at}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 의존 연결 — 지금의 상태(고른 기간과 무관). 값이 없으면 "아직 확인하지 않았습니다" · 낡으면 확인한 시각과 함께. */
function DependencySection({ dependencies, connection, now }: {
  dependencies: TrafficDependencyStreamState | undefined; connection: TrafficMapStreamState["connection"]; now: number | undefined;
}) {
  const shown = dependencies?.shown ?? null;
  return (
    <>
      <h2 className={styles.sectionTitle}>의존 연결</h2>
      {shown === null ? <p className={parts.empty}>의존 연결은 아직 확인하지 않았습니다</p> : (
        <>
          <DependencyFigure lines={shown.lines} />
          <p className={styles.meta}>의존 연결은 지금의 상태입니다 — 고른 기간과 무관합니다</p>
          {isDependencyStale(dependencies!, connection, now ?? Date.parse(shown.checkedAt)) && (
            <p className={styles.note} role="note">{`의존 연결은 ${formatKoreanLogTime(shown.checkedAt)} 에 확인한 값입니다 — 지금 값이 아닐 수 있습니다`}</p>
          )}
          <DependencyTable lines={shown.lines} checkedAt={shown.checkedAt} />
        </>
      )}
      {dependencies !== undefined && dependencies.brokenEvents > 0 && <p className={styles.note} role="note">{`깨진 의존 갱신 ${dependencies.brokenEvents}건을 버렸습니다`}</p>}
    </>
  );
}

function MapContent({ view, referenceAt, dependencyLines }: { view: TrafficMapView; referenceAt: string; dependencyLines: readonly DependencyLine[] | null }) {
  const missingServers = view.servers.filter((server) => server.missing.length > 0).map((server) => server.server);
  return (
    <>
      <p className={styles.meta}>{`조회 기간(KST) ${formatKoreanLogTime(view.from)} ~ ${formatKoreanLogTime(view.to)}`}</p>
      {view.delayedServers.length > 0 && (
        <p className={styles.note} role="note">{`수집이 밀린 서버: ${view.delayedServers.join(", ")} — 그 서버가 받은 요청은 지도에 덜 들어왔을 수 있습니다`}</p>
      )}
      {missingServers.length > 0 && (
        <p className={styles.note} role="note">{`읽지 못한 구간이 있는 서버: ${missingServers.join(", ")} — 그 구간의 요청은 지도에 덜 들어왔을 수 있습니다`}</p>
      )}
      {view.hasFilling && <p className={styles.note} role="note">채우는 중인 선이 있습니다 — 그 수는 아직 늘 수 있고 판정(색)에 쓰지 않습니다</p>}
      {view.gapServers.length > 0 && (
        <p className={styles.note} role="note">
          {`최근에 잃은 항목: ${view.gapServers.map((gap) => `${gap.server} ${gap.sequenceGaps}개`).join(", ")} — 이 기간의 것인지는 알 수 없습니다`}
        </p>
      )}
      {view.edgesTruncated && <p className={styles.note} role="note">{`선이 ${view.edgeTotal}개라 요청이 많은 ${view.edges.length}개만 보입니다`}</p>}
      {view.edges.length === 0 && (
        <p className={parts.empty}>
          {view.delayedServers.length > 0 ? "이 기간에 받은 선이 없습니다 — 수집이 밀린 서버가 있어 아직 모를 수 있습니다"
            : missingServers.length > 0 ? "이 기간에 받은 선이 없습니다 — 읽지 못한 구간이 있는 서버가 있어 아직 모를 수 있습니다"
              : "이 기간에 지나간 요청이 없습니다"}
        </p>
      )}
      <TrafficServerMapSection view={view} referenceAt={referenceAt} dependencyLines={dependencyLines} />
      {view.edges.length > 0 && (
        <>
          <h2 className={styles.sectionTitle}>통신 선</h2>
          <EdgeTable view={view} />
        </>
      )}
      {view.servers.length > 0 && (
        <>
          <h2 className={styles.sectionTitle}>수집 상태</h2>
          <ServerTable view={view} />
        </>
      )}
    </>
  );
}

export function TrafficMapBody({ range, state, dependencies, now }: TrafficMapBodyProps) {
  const shown = state.shown;
  const shownAt = shown === null ? null : formatKoreanLogTime(shown.fetchedAt);
  const stale = shown !== null && (state.connection === "reconnecting" || state.connection === "reopened" || state.connection === "session_ended");
  return (
    <section className={styles.body} aria-label={`통신 지도 — ${TRAFFIC_MAP_RANGE_LABELS[range]}`}>
      <ConnectionStatus state={state} />
      {stale && <p className={styles.note} role="note">{`아래 값은 ${shownAt} 의 것입니다 — 지금 값이 아닐 수 있습니다`}</p>}
      {state.failure !== null && (
        <div className={parts.problem} role="alert">
          {shown === null
            ? <p className={parts.problemTitle}>{`지도를 읽지 못했습니다 — 관측 서버: ${failureText(state.failure)}`}</p>
            : <>
              <p className={parts.problemTitle}>{`관측 서버에 닿지 못함 — ${failureText(state.failure)}`}</p>
              <p className={parts.problemDetail}>{`아래는 ${shownAt} 에 받은 값입니다`}</p>
            </>}
        </div>
      )}
      {state.brokenEvents > 0 && <p className={styles.note} role="note">{`깨진 갱신 ${state.brokenEvents}건을 버렸습니다`}</p>}
      {shown === null
        ? state.failure === null && <p className={parts.empty}>아직 받은 지도가 없습니다</p>
        : shown.map.ok && <MapContent view={shown.map.value} referenceAt={shown.fetchedAt} dependencyLines={dependencies?.shown?.lines ?? null} />}
      <DependencySection dependencies={dependencies} connection={state.connection} now={now} />
    </section>
  );
}
