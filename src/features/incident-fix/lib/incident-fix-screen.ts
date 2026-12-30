/** 수정하기 화면의 꼴(순수 — 서버 진입 함수가 채우고 화면이 그린다) · 경로와 입력 검증 · 고정 글 · diff 를 접는 법. */
import type { FixAnswer } from "@/features/incident-fix/lib/fix-answer";
import { lineDiff, type DiffLine } from "@/features/incident-fix/lib/fix-diff";
import type { FixGenerationFailureReason } from "@/features/incident-fix/lib/fix-generation";
import { SPECIAL_BLANKS, TRAILING_BLANK, linesOf, type FixCaution, type FixCautionKind, type FixedFile, type FixPatchRejection } from "@/features/incident-fix/lib/fix-patch-check";
import type { FixPublication } from "@/features/incident-fix/lib/fix-publication";
import type { PullRequestLink, PullRequestView, ReadFailureReason, TestCheckState } from "@/features/incident-fix/lib/fix-repository-reader";
import type { FixStatus, StoredFixAttempt } from "@/features/incident-fix/lib/fix-store";
import { ANALYSIS_FAILURE_TEXTS } from "@/features/incident-analysis/lib/incident-analysis-screen";
import { isIncidentId } from "@/features/incidents/lib/incident-id";
import { singleValue } from "@/shared/lib/query-input";
import { invalidInput, type SearchParamsInput, type UpstreamFailure } from "@/shared/lib/upstream-result";

export const INCIDENT_FIX_PATH = "/incidents/fix";
export const INCIDENT_FIX_START_PATH = "/api/incidents/fix";
/** 만들거나 올리는 중일 때만 화면이 다시 읽는 간격(meta refresh). */
export const INCIDENT_FIX_REFRESH_SECONDS = 5;

export const INCIDENT_FIX_TEXT = {
  title: "수정하기",
  requestLink: "수정 요청 — 보낼 글 미리 보기",
  previewTitle: "보낼 글 그대로",
  previewNote: "분석의 원인 · 대처법(가린 글)과 공개된 소스를 Claude 에게 보냅니다. 누르면 하루 상한에서 한 번을 씁니다.",
  send: "이 글을 보낸다",
  noAttempt: "아직 만든 수정이 없습니다",
  unreadable: "저장된 수정 하나를 읽지 못했습니다",
  sentText: "보낸 글 그대로",
  toIncident: "문제 화면으로",
  toAnalysis: "분석 화면으로",
  toFix: "수정하기 화면으로 돌아가기",
  off: "수정 제안이 꺼져 있습니다",
  storeUnavailable: "저장소에 닿지 못해 수정을 보이거나 시작할 수 없습니다",
  stalePreview: "미리본 뒤 분석이나 소스가 바뀌었거나 다른 문제의 미리보기입니다 — 미리보기를 다시 열어 주세요",
  previewExpired: "미리보기는 연 뒤 10분 동안만 보낼 수 있습니다 — 미리보기를 다시 열어 주세요",
  previewUsed: "이미 쓴 미리보기입니다 — 결과는 수정하기 화면에 있습니다. 없으면 시작하지 못한 것이니 미리보기를 다시 열어 주세요",
  startFailed: "저장소에 닿지 못해 시작하지 못했습니다. Claude 에게 보내지 않았습니다 — 이 미리보기는 다시 쓸 수 없으니 잠시 뒤 미리보기를 다시 열어 주세요",
  lockHeld: "다른 요청이 잠금을 쥐고 있습니다. 길면 7분 뒤 다시 요청하세요",
  malformed: "수정하기 화면의 미리보기 폼으로만 보낼 수 있습니다 — 미리보기를 다시 열어 주세요",
  boundary: "자료와 겹치지 않는 경계 표지를 뽑지 못했습니다 — 미리보기를 다시 열어 주세요",
  olderReady: "만들어 둔 수정입니다 — 내용은 가장 최근 것만 보입니다",
  patchChanged: "저장된 수정을 다시 검사하니 규칙에 걸립니다 — 새로 만들어 주세요",
  // 올라갈 것
  publicWarning: "올리면 누구나 볼 수 있고, 닫거나 지워도 공개된 내용은 되돌리지 못합니다.",
  noCaution: "정해진 낱말에 걸린 것이 없습니다. 안전하다는 뜻은 아닙니다.",
  reasonPrivate: "이 글은 공개되지 않습니다",
  uploadOff: "PR 만들기는 아직 꺼져 있습니다",
  checkPassed: "테스트를 통과했습니다. 안전하다는 뜻은 아닙니다. 병합 전에 diff 와 기존 테스트 수를 보세요",
  pullRequestMoved: "올린 뒤 PR 의 내용이 바뀌었습니다. 아래 검사 결과는 이 수정의 것이 아닐 수 있습니다",
  fileEmptied: "이 파일은 비게 됩니다",
  pullRequestUnavailable: "PR 의 지금 상태를 읽지 못했습니다",
} as const;

/** 상태마다의 글. ready 는 올라갈 것을, opened 는 PR 을 따로 보인다. */
export const FIX_STATUS_TEXTS: Readonly<Record<Exclude<FixStatus, "ready" | "opened" | "failed" | "rejected" | "upload_failed">, string>> = {
  generating: "고칠 글을 만드는 중입니다(길면 5분 남짓). 그동안 채팅과 분석은 \"바쁨\"을 받습니다",
  interrupted: "끊김 — 결과를 모릅니다. 실행 자리는 한 번을 셌을 수 있습니다",
  no_fix: "Claude 가 고치지 않았습니다",
  uploading: "PR 을 만드는 중입니다",
  upload_interrupted: "결과를 모릅니다. 다시 누르면 GitHub 에서 먼저 찾아봅니다",
  head_mismatch: "PR 의 내용이 올린 것과 달라 닫았습니다",
};

/** 요청할 수 없는 까닭 — 앞의 것이 먼저 걸린다. */
export type FixRefusal =
  | "closed" | "unchecked" | "kind_not_supported" | "service_not_supported" | "no_analysis" | "analysis_too_old" | "open_pull_request" | "workflow_changed"
  | "test_name_exhausted" | "source_too_long" | "store_unavailable" | ReadFailureReason;

export const FIX_REFUSAL_TEXTS: Readonly<Record<FixRefusal, string>> = {
  closed: "이 문제는 지금 열려 있지 않습니다 — 수정을 요청할 수 없습니다",
  unchecked: "이 문제가 지금 열려 있는지 확인하지 못했습니다 — 수정을 요청할 수 없습니다",
  kind_not_supported: "오류 로그와 배포 실패 문제에서만 수정을 요청할 수 있습니다",
  service_not_supported: "이 서비스는 수정 제안의 대상이 아닙니다",
  no_analysis: "이번에 열린 문제의 성공한 분석이 없습니다 — 먼저 분석을 요청하세요",
  analysis_too_old: "분석을 보낸 지 24시간이 지났습니다 — 분석을 다시 요청하세요",
  open_pull_request: "이 문제의 열린 PR 이 이미 있습니다",
  workflow_changed: "검사의 정의가 바뀌었습니다. 사람이 새 판을 읽고 프로필의 해시를 고쳐야 다시 열립니다",
  test_name_exhausted: "이 문제의 새 테스트 이름이 모두 찼습니다 — 앞의 수정을 정리해야 합니다",
  store_unavailable: INCIDENT_FIX_TEXT.storeUnavailable,
  source_too_long: "보낼 글이 6만 자를 넘어 보낼 수 없습니다",
  source_unavailable: "GitHub 에서 소스를 읽지 못했습니다",
  source_unreadable: "소스 파일이 UTF-8 이 아니거나 해시가 맞지 않아 쓸 수 없습니다",
  rate_limited: "GitHub 의 호출 한도를 넘었습니다 — 잠시 뒤 다시 열어 주세요",
};

const GENERATION_FAILURE_TEXTS: Readonly<Record<FixGenerationFailureReason, string>> = {
  ...ANALYSIS_FAILURE_TEXTS,
  timeout: "Claude 가 시간 안에 답하지 않았습니다(300초)",
  check_failed: "만든 수정을 검사하지 못해 버렸습니다",
};

const REJECTION_TEXTS: Readonly<Record<FixPatchRejection, string>> = {
  path: "고칠 수 없는 파일",
  unreadable: "보이지 않는 글자나 인코딩 선언",
  edit_mismatch: "고칠 자리를 기준 파일에서 하나로 찾지 못함",
  no_change: "바뀐 것이 없음",
  no_test: "새 테스트가 없음",
  test_control: "새 테스트가 pytest 의 확장 자리를 씀",
  too_large: "한도를 넘는 크기",
  secret: "비밀값처럼 보이는 글",
  evidence_leak: "분석의 글을 옮김",
};

const NOTHING_WRITTEN = "GitHub 에 쓴 것은 없습니다";
const BRANCH_MAY_REMAIN = "GitHub 에 브랜치가 남았을 수 있습니다";
const UPLOAD_FAILURE_TEXTS: Readonly<Record<string, string>> = {
  open_pull_request: `이 문제의 열린 PR 이 이미 있습니다. ${NOTHING_WRITTEN}`,
  base_moved: `그사이 main 에서 같은 파일이 바뀌었습니다. ${NOTHING_WRITTEN}`,
  workflow_changed: `${FIX_REFUSAL_TEXTS.workflow_changed}. ${NOTHING_WRITTEN}`,
  ruleset_mismatch: `저장소의 보호 규칙이 기대와 달라 멈췄습니다. ${NOTHING_WRITTEN}`,
  app_unauthorized: `GitHub 이 App 의 키나 ID 를 받지 않았습니다. ${NOTHING_WRITTEN}`,
  installation_gone: `App 이 지워졌거나 저장소가 빠졌습니다. ${NOTHING_WRITTEN}`,
  pull_request_unknown: `PR 이 만들어졌는지 모릅니다. ${BRANCH_MAY_REMAIN}`,
};

/** 실패한 시도의 글 — 모르는 낱말이면 낱말을 그대로 보인다(저장할 때 소문자와 밑줄뿐이다). */
export function fixFailureText(attempt: StoredFixAttempt): string {
  const { state, failure } = attempt;
  if (failure === null) return "";
  const { reason, path } = failure;
  if (state === "rejected") return `만든 수정이 규칙에 걸려 버렸습니다 — ${REJECTION_TEXTS[reason as FixPatchRejection]}${path === null ? "" : ` ${path}`}`;
  if (state === "upload_failed") return UPLOAD_FAILURE_TEXTS[reason] ?? `PR 을 만들지 못했습니다(${reason}). ${BRANCH_MAY_REMAIN}`;
  return `${GENERATION_FAILURE_TEXTS[reason as FixGenerationFailureReason] ?? `고칠 글을 만들지 못했습니다(${reason})`}. ${NOTHING_WRITTEN}`;
}

/** head_mismatch 인데 PR 을 닫지 못한 것 — 사람이 곧바로 닫아야 한다. */
export const FIX_HEAD_MISMATCH_OPEN = "head_mismatch_open";
export const FIX_HEAD_MISMATCH_OPEN_TEXT = "PR 의 내용이 올린 것과 다른데 닫지 못했습니다. 지금 GitHub 에서 닫으세요";

export const FIX_CAUTION_TEXTS: Readonly<Record<FixCautionKind, string>> = {
  import: "새 import",
  environment: "환경 변수를 읽음",
  process: "다른 프로그램이나 글을 실행함",
  network: "바깥으로 연결함",
  file: "파일을 읽거나 씀",
  test_aware: "앱 코드가 테스트 중인지 알아볼 수 있습니다",
  test_control: "다른 테스트를 끌 수 있는 코드입니다. PR 의 기존 테스트 수를 꼭 견주세요",
  wide_blank: "긴 빈칸이 이어짐 — 뒤에 코드가 있는지 보세요",
  special_blank: "보통이 아닌 빈칸이 있음 — 화면에서는 보통의 빈칸처럼 보입니다",
  trailing_blank: "줄 끝에 빈칸이 있음",
  right_to_left: "오른쪽에서 왼쪽으로 쓰는 글자가 있음 — 다른 화면에서는 차례가 다르게 보일 수 있습니다",
  end_newline: "파일 끝의 줄바꿈이 달라짐",
};

export const TEST_CHECK_LABELS: Readonly<Record<TestCheckState, string>> = { waiting: "기다림", running: "도는 중", passed: "통과", failed: "실패", missing: "모름" };
export const PULL_REQUEST_STATE_LABELS: Readonly<Record<PullRequestView["state"], string>> = { open: "열림", closed: "닫힘", merged: "병합됨" };

export function mergeableLabel(mergeable: boolean | null): string {
  if (mergeable === null) return "아직 모름";
  return mergeable ? "없음" : "있음";
}

// ---- 올라갈 것 ----

export interface FixLineView extends DiffLine {
  /** 줄 밑에 적는 알림 — 눈으로 보아서는 알기 어려운 주의(LINE_NOTES)가 걸린 줄만 */
  notes: readonly string[];
}

/** 이어 보이는 줄의 묶음. folded 면 바뀌지 않은 줄만 들어 있다. */
export interface FixLineBlock {
  folded: boolean;
  lines: FixLineView[];
}

export interface FixFileView {
  path: string;
  kind: FixedFile["kind"];
  blocks: FixLineBlock[];
  /** 파일 끝의 줄바꿈이 없어졌는가 · 생겼는가 · 그대로인가 */
  endNewline: "removed" | "added" | null;
  /** 내용이 하나도 남지 않는가 */
  isEmptied: boolean;
}

/** 이보다 많이 이어진 "바뀌지 않은 줄"만 접는다. */
const UNFOLDED_SAME_LINES = 6;
const TAB_WIDTH = 8;

function widestBlank(text: string): number {
  return Math.max(0, ...(text.replaceAll("\t", " ".repeat(TAB_WIDTH)).match(/\p{White_Space}+/gu) ?? []).map((blank) => blank.length));
}

const LINE_NOTES: Partial<Record<FixCautionKind, (text: string) => string>> = {
  wide_blank: (text) => `이어진 빈칸 ${widestBlank(text)}개 — 뒤에 코드가 있는지 보세요`,
  special_blank: (text) => `보통이 아닌 빈칸 ${[...new Set(text.match(SPECIAL_BLANKS))].map((blank) => `U+${blank.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`).join(" · ")}`,
  trailing_blank: (text) => `줄 끝에 빈칸 ${TRAILING_BLANK.exec(text)?.[0].length ?? 0}개`,
  right_to_left: () => "오른쪽에서 왼쪽으로 쓰는 글자 — 여기서는 적힌 차례 그대로 보입니다",
};

/** 파일 하나의 보이는 꼴. base 는 기준의 내용(새 파일이면 null).
 * 주의가 걸린 줄을 품은 묶음은 접지 않는다 — 줄 비교는 한 방향이라, 자리를 옮긴 위험한 줄이 여기서는 "바뀌지 않은 줄"일 수 있다. */
export function fixFileView(file: FixedFile, base: string | null, cautions: readonly FixCaution[]): FixFileView {
  const cautionsHere = cautions.filter(({ path }) => path === file.path);
  const cautionLines = new Set(cautionsHere.map(({ line }) => line));
  const notesOf = ({ newLine, text }: DiffLine) => cautionsHere.filter(({ line }) => line === newLine).flatMap(({ kind }) => LINE_NOTES[kind]?.(text) ?? []);
  const diff: DiffLine[] = base === null
    ? linesOf(file.content).map((text, index) => ({ kind: "added", oldLine: null, newLine: index + 1, text }))
    : lineDiff(base, file.content);

  const runs: FixLineView[][] = [];
  let previousIsSame: boolean | null = null;
  for (const line of diff) {
    const isSame = line.kind === "same";
    if (isSame !== previousIsSame) runs.push([]);
    previousIsSame = isSame;
    runs[runs.length - 1].push({ ...line, notes: notesOf(line) });
  }
  const isFolded = (lines: readonly FixLineView[]) => lines[0].kind === "same" && lines.length > UNFOLDED_SAME_LINES
    && !lines.some(({ newLine }) => newLine !== null && cautionLines.has(newLine));
  const isEmptied = file.content === "";
  const hadNewline = base === null || base.endsWith("\n");
  const hasNewline = file.content.endsWith("\n");
  return {
    path: file.path, kind: file.kind, blocks: runs.map((lines) => ({ folded: isFolded(lines), lines })),
    endNewline: base === null || isEmptied || hadNewline === hasNewline ? null : hasNewline ? "added" : "removed", isEmptied,
  };
}

export interface FixProposalView {
  /** `<소유자>/<저장소>` */
  repository: string;
  baseCommit: string;
  publication: FixPublication;
  cautions: readonly FixCaution[];
  /** 앱 파일(경로 차례) */
  appFiles: FixFileView[];
  newTest: FixFileView;
  addedLines: number;
  removedLines: number;
  workflowChanged: boolean;
}

// ---- 화면 ----

export type FixIncidentState =
  | { state: "open"; kindLabel: string; target: string }
  | { state: "closed" }
  | { state: "unchecked" };

export interface FixRefusalView {
  reason: FixRefusal;
  pullRequest: PullRequestLink | null;
}

export type FixPreviewState =
  | { kind: "ready"; prompt: string; token: string; characters: number; baseCommit: string; testPath: string; workflowChanged: boolean }
  | { kind: "refused"; refusal: FixRefusalView }
  | { kind: "no_boundary" };

/** 시도의 상태에 더해 그 순간에 읽은 것 — 필요한 시도에만 싣는다. */
export type FixAttemptDetail =
  | { kind: "none" }
  | { kind: "proposal"; view: FixProposalView }
  | { kind: "source_failed"; reason: ReadFailureReason }
  | { kind: "patch_changed" }
  | { kind: "pull_request"; view: PullRequestView | null; check: TestCheckState | null };

export type FixAttemptView =
  | { kind: "unreadable" }
  | { kind: "attempt"; attempt: StoredFixAttempt; status: FixStatus; answer: FixAnswer | null; detail: FixAttemptDetail };

export interface IncidentFixScreenData {
  checkedAt: string;
  incidentId: string;
  incident: FixIncidentState;
  /** 지금 요청할 수 없는 까닭(GitHub 을 읽지 않고 아는 것만). 있으면 요청 링크가 없다 */
  refusal: FixRefusalView | null;
  /** `&preview=1` 로 열었는가 — 도는 중이라 미리보기를 보이지 않아도 참이다 */
  openedAsPreview: boolean;
  /** preview=1 일 때만 */
  preview: FixPreviewState | null;
  history: { ok: true; attempts: FixAttemptView[] } | { ok: false };
  /** 올리기에 모자란 설정의 이름 */
  uploadMissing: readonly string[];
}

export type IncidentFixScreenOutcome =
  | { kind: "invalid_input" }
  | { kind: "off"; incidentId: string; missing: readonly string[] }
  | { kind: "screen"; data: IncidentFixScreenData };

export function isFixInProgress(status: FixStatus): boolean {
  return status === "generating" || status === "uploading";
}

/** `/incidents/fix?incident=<식별자>`(+ `&preview=1`). */
export function incidentFixHref(incidentId: string, preview = false): string {
  const search = new URLSearchParams({ incident: incidentId });
  if (preview) search.set("preview", "1");
  return `${INCIDENT_FIX_PATH}?${search.toString()}`;
}

/** 입력: `incident`(필수) · `preview`(없음 또는 정확히 "1"). 틀리면 다른 서버를 부르지 않는다. */
export function parseIncidentFixQuery(input: SearchParamsInput): { ok: true; query: { incidentId: string; preview: boolean } } | UpstreamFailure {
  const incident = singleValue(input, "incident");
  if (incident === null || incident === "many" || !isIncidentId(incident)) return invalidInput("incident");
  const preview = singleValue(input, "preview");
  if (preview === "many" || (preview !== null && preview !== "1")) return invalidInput("preview");
  return { ok: true, query: { incidentId: incident, preview: preview === "1" } };
}
