/** 수정하기 화면(서버 컴포넌트 — 스크립트 없음). 받은 값만 그린다. 모델이 쓴 글과 소스는 React 의 글자 출력으로만 낸다.
 * 올라갈 것은 접지 않는다 — 접는 것은 바뀌지 않은 줄의 긴 묶음뿐이다. 만들거나 올리는 중일 때만 다시 읽는다. */
import type { ReactNode } from "react";
import { formatKoreanTime } from "@/features/deploys/lib/deploy-format";
import { incidentAnalysisHref } from "@/features/incident-analysis/lib/incident-analysis-screen";
import {
  FIX_CAUTION_TEXTS, FIX_HEAD_MISMATCH_OPEN, FIX_HEAD_MISMATCH_OPEN_TEXT, FIX_REFUSAL_TEXTS, FIX_STATUS_TEXTS, INCIDENT_FIX_REFRESH_SECONDS, INCIDENT_FIX_START_PATH,
  INCIDENT_FIX_TEXT, PULL_REQUEST_STATE_LABELS, TEST_CHECK_LABELS, fixFailureText, incidentFixHref, isFixInProgress, mergeableLabel,
  type FixAttemptDetail, type FixAttemptView, type FixFileView, type FixLineView, type FixPreviewState, type FixProposalView, type FixRefusalView,
  type IncidentFixScreenData, type IncidentFixScreenOutcome,
} from "@/features/incident-fix/lib/incident-fix-screen";
import { INCIDENTS_PATH, incidentHref } from "@/features/incidents/lib/incidents-query";
import { UPSTREAM_FAILURE_MESSAGES } from "@/shared/lib/upstream-result";
import parts from "@/shared/ui/screen-parts.module.css";
import styles from "@/features/incident-fix/ui/IncidentFixScreen.module.css";

/** 제어 문자(줄바꿈 · 탭 밖)와 서식 문자(방향 바꾸기 · 폭 없는 글자)를 지운다 — 모델이 쓴 까닭에만. 올라갈 것은 패치 검사가 이미 막았다. */
function visibleText(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}]/gu, (character) => (character === "\n" || character === "\t" ? character : ""));
}

function KoreanTime({ value }: { value: string }) {
  return <time dateTime={value} title={`UTC ${value}`}>{formatKoreanTime(value)}</time>;
}

function PullRequestAnchor({ link }: { link: { number: number; url: string } }) {
  return <a href={link.url} rel="noreferrer">{`PR #${link.number}`}</a>;
}

function RefusalNote({ refusal }: { refusal: FixRefusalView }) {
  return (
    <p className={styles.failure}>
      {FIX_REFUSAL_TEXTS[refusal.reason]}{refusal.pullRequest !== null && <>{" — "}<PullRequestAnchor link={refusal.pullRequest} /></>}
    </p>
  );
}

// ---- 올라갈 것 ----

const LINE_MARKS = { same: " ", added: "+", removed: "−" } as const;
const LINE_NAMES = { same: null, added: "더한 줄", removed: "지운 줄" } as const;

function CodeLines({ lines, isNewFile }: { lines: readonly FixLineView[]; isNewFile: boolean }) {
  return (
    <table className={styles.code}>
      <tbody>
        {lines.map((line, index) => (
          <tr key={index} className={isNewFile ? undefined : styles[line.kind]}>
            {!isNewFile && <td className={styles.lineNumber}>{line.oldLine}</td>}
            <td className={styles.lineNumber}>{line.newLine}</td>
            {!isNewFile && <td className={styles.mark} aria-label={LINE_NAMES[line.kind] ?? undefined}>{LINE_MARKS[line.kind]}</td>}
            <td className={styles.lineText}>
              {line.text}
              {line.notes.map((note) => <span key={note} className={styles.lineNote}>{note}</span>)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function FileBlock({ file }: { file: FixFileView }) {
  const isNewFile = file.kind === "added";
  return (
    <section className={styles.file} aria-label={file.path}>
      <h4 className={styles.filePath}>{file.path}</h4>
      {file.blocks.map(({ folded, lines }, index) => (folded ? (
        <details key={index} className={styles.folded}>
          <summary>{`바뀌지 않은 줄 ${lines.length}개`}</summary>
          <CodeLines lines={lines} isNewFile={isNewFile} />
        </details>
      ) : <CodeLines key={index} lines={lines} isNewFile={isNewFile} />))}
      {file.isEmptied && <p className={styles.note}>{INCIDENT_FIX_TEXT.fileEmptied}</p>}
      {file.endNewline !== null && <p className={styles.note}>{`파일 끝의 줄바꿈이 ${file.endNewline === "removed" ? "없어집니다" : "생깁니다"}`}</p>}
    </section>
  );
}

function CautionList({ cautions }: { cautions: FixProposalView["cautions"] }) {
  if (cautions.length === 0) return <p className={styles.muted}>{INCIDENT_FIX_TEXT.noCaution}</p>;
  const kinds = [...new Set(cautions.map(({ kind }) => kind))];
  return (
    <ul className={styles.cautions}>
      {kinds.map((kind) => (
        <li key={kind}>
          <strong>{FIX_CAUTION_TEXTS[kind]}</strong>
          <span className={styles.places}>{cautions.filter((caution) => caution.kind === kind).map(({ path, line }) => `${path}:${line}`).join(" · ")}</span>
        </li>
      ))}
    </ul>
  );
}

function ProposalBlock({ view, reason, uploadMissing }: { view: FixProposalView; reason: string; uploadMissing: readonly string[] }) {
  const { publication } = view;
  return (
    <>
      <p className={styles.warning} role="note"><strong>{INCIDENT_FIX_TEXT.publicWarning}</strong></p>
      {view.workflowChanged && <p className={styles.note}>{FIX_REFUSAL_TEXTS.workflow_changed}</p>}
      <h3 className={styles.partTitle}>공개될 글</h3>
      <dl className={styles.summary}>
        <dt>저장소</dt><dd>{view.repository}</dd>
        <dt>기준 커밋</dt><dd><code>{view.baseCommit}</code></dd>
        <dt>브랜치</dt><dd><code>{publication.branch}</code></dd>
        <dt>제목</dt><dd>{publication.title}</dd>
        <dt>본문</dt><dd><p className={styles.plainText}>{publication.body}</p></dd>
      </dl>
      <h3 className={styles.partTitle}>주의해서 볼 곳</h3>
      <CautionList cautions={view.cautions} />
      <h3 className={styles.partTitle}>{`고친 파일 ${view.appFiles.length}개 · 더한 줄 ${view.addedLines} · 지운 줄 ${view.removedLines}`}</h3>
      {view.appFiles.map((file) => <FileBlock key={file.path} file={file} />)}
      <h3 className={styles.partTitle}>새 테스트</h3>
      <FileBlock file={view.newTest} />
      <h3 className={styles.partTitle}>Claude 가 적은 까닭</h3>
      <p className={styles.muted}>{INCIDENT_FIX_TEXT.reasonPrivate}</p>
      <p className={styles.plainText}>{visibleText(reason)}</p>
      <p className={styles.note}>
        {INCIDENT_FIX_TEXT.uploadOff}{uploadMissing.length > 0 && ` — 비었거나 쓸 수 없는 설정: ${uploadMissing.join(" · ")}`}
      </p>
    </>
  );
}

// ---- 시도 ----

function PullRequestBlock({ link, commit, detail }: { link: { number: number; url: string }; commit: string | null; detail: FixAttemptDetail }) {
  const view = detail.kind === "pull_request" ? detail.view : null;
  const check = detail.kind === "pull_request" ? detail.check : null;
  const isMoved = view !== null && view.headCommit !== commit;
  return (
    <>
      {isMoved && <p className={styles.failure}>{INCIDENT_FIX_TEXT.pullRequestMoved}</p>}
      <p>
        <PullRequestAnchor link={link} />
        {view !== null && `${view.draft ? " · draft" : ""} · 검사 ${TEST_CHECK_LABELS[check ?? "missing"]} · 충돌 ${mergeableLabel(view.mergeable)} · ${PULL_REQUEST_STATE_LABELS[view.state]}`}
      </p>
      {detail.kind === "pull_request" && view === null && <p className={styles.failure}>{INCIDENT_FIX_TEXT.pullRequestUnavailable}</p>}
      {check === "passed" && !isMoved && <p className={styles.note}>{INCIDENT_FIX_TEXT.checkPassed}</p>}
    </>
  );
}

function StatusBlock({ entry }: { entry: Extract<FixAttemptView, { kind: "attempt" }> }) {
  const { attempt, status, answer, detail } = entry;
  const pullRequest = attempt.upload?.pullRequest ?? null;
  switch (status) {
    case "generating":
    case "uploading": return <p className={styles.note} role="status">{FIX_STATUS_TEXTS[status]}</p>;
    case "interrupted":
    case "upload_interrupted": return <p className={styles.failure}>{FIX_STATUS_TEXTS[status]}</p>;
    case "no_fix": return (
      <>
        <p><strong>{FIX_STATUS_TEXTS.no_fix}</strong></p>
        {answer !== null && <p className={styles.plainText}>{visibleText(answer.reason)}</p>}
      </>
    );
    case "failed":
    case "rejected":
    case "upload_failed": return <p className={styles.failure}>{fixFailureText(attempt)}</p>;
    case "opened": return pullRequest === null ? null : <PullRequestBlock link={pullRequest} commit={attempt.upload?.commit ?? null} detail={detail} />;
    case "head_mismatch": {
      const isStillOpen = attempt.failure?.reason === FIX_HEAD_MISMATCH_OPEN;
      return (
        <p className={styles.failure} role={isStillOpen ? "alert" : undefined}>
          {isStillOpen ? <strong>{FIX_HEAD_MISMATCH_OPEN_TEXT}</strong> : FIX_STATUS_TEXTS.head_mismatch}
          {pullRequest !== null && <>{" — "}<PullRequestAnchor link={pullRequest} /></>}
        </p>
      );
    }
    case "ready": return detail.kind === "none" ? <p className={styles.muted}>{INCIDENT_FIX_TEXT.olderReady}</p> : null;
  }
}

function AttemptBlock({ entry, uploadMissing }: { entry: FixAttemptView; uploadMissing: readonly string[] }) {
  if (entry.kind === "unreadable") return <section className={styles.section}><p className={styles.failure}>{INCIDENT_FIX_TEXT.unreadable}</p></section>;
  const { attempt, detail, answer } = entry;
  const duration = attempt.durationMilliseconds === null ? "" : ` · ${Math.round(attempt.durationMilliseconds / 1000)}초`;
  return (
    <section className={styles.section} aria-label={`수정 ${attempt.requestId}`}>
      <p className={styles.meta}>보낸 시각(KST) <KoreanTime value={attempt.startedAt} />{` · ${attempt.requestedBy}${duration}`}</p>
      <StatusBlock entry={entry} />
      {detail.kind === "proposal" && <ProposalBlock view={detail.view} reason={answer?.reason ?? ""} uploadMissing={uploadMissing} />}
      {detail.kind === "source_failed" && <p className={styles.failure}>{FIX_REFUSAL_TEXTS[detail.reason]}</p>}
      {detail.kind === "patch_changed" && <p className={styles.failure}>{INCIDENT_FIX_TEXT.patchChanged}</p>}
      <details>
        <summary>{INCIDENT_FIX_TEXT.sentText}</summary>
        <pre className={styles.sentText}>{attempt.prompt}</pre>
      </details>
    </section>
  );
}

// ---- 화면 ----

function PreviewBlock({ incidentId, preview }: { incidentId: string; preview: FixPreviewState }) {
  if (preview.kind === "refused") return <RefusalNote refusal={preview.refusal} />;
  if (preview.kind === "no_boundary") return <p className={styles.failure}>{INCIDENT_FIX_TEXT.boundary}</p>;
  return (
    <section className={styles.section} aria-labelledby="fix-preview">
      <h2 id="fix-preview" className={styles.sectionTitle}>{INCIDENT_FIX_TEXT.previewTitle}</h2>
      <p className={styles.muted}>{INCIDENT_FIX_TEXT.previewNote}</p>
      {preview.workflowChanged && <p className={styles.note}>{FIX_REFUSAL_TEXTS.workflow_changed}</p>}
      <dl className={styles.summary}>
        <dt>기준 커밋</dt><dd><code>{preview.baseCommit}</code></dd>
        <dt>새 테스트의 자리</dt><dd><code>{preview.testPath}</code></dd>
        <dt>길이</dt><dd>{`${preview.characters}자`}</dd>
      </dl>
      <pre className={styles.sentText}>{preview.prompt}</pre>
      <form method="post" action={INCIDENT_FIX_START_PATH}>
        <input type="hidden" name="incident" value={incidentId} />
        <input type="hidden" name="preview" value={preview.token} />
        <button type="submit" className={styles.send}>{INCIDENT_FIX_TEXT.send}</button>
      </form>
    </section>
  );
}

function BackLinks({ incidentId }: { incidentId: string }) {
  return <><a href={incidentHref(incidentId)}>{INCIDENT_FIX_TEXT.toIncident}</a> · <a href={incidentAnalysisHref(incidentId)}>{INCIDENT_FIX_TEXT.toAnalysis}</a></>;
}

function ScreenBody({ data }: { data: IncidentFixScreenData }) {
  const { incidentId, incident, refusal, preview, history } = data;
  const attempts = history.ok ? history.attempts : [];
  const isBusy = attempts.some((entry) => entry.kind === "attempt" && isFixInProgress(entry.status));
  // 미리보기 주소로 다시 읽으면 끝난 뒤에 결과 대신 새 미리보기가 열린다
  const refresh = data.openedAsPreview ? `${INCIDENT_FIX_REFRESH_SECONDS}; url=${incidentFixHref(incidentId)}` : String(INCIDENT_FIX_REFRESH_SECONDS);
  return (
    <>
      {isBusy && <meta httpEquiv="refresh" content={refresh} />}
      <p className={styles.meta}>조회 시각(KST) <KoreanTime value={data.checkedAt} /> · <BackLinks incidentId={incidentId} /></p>
      {incident.state === "open" && <p><strong>{`${incident.kindLabel} — ${incident.target}`}</strong></p>}
      {refusal !== null && <RefusalNote refusal={refusal} />}
      {!history.ok && refusal?.reason !== "store_unavailable" && <p className={styles.failure}>{INCIDENT_FIX_TEXT.storeUnavailable}</p>}
      {refusal === null && history.ok && !isBusy && preview === null && <p><a href={incidentFixHref(incidentId, true)}>{INCIDENT_FIX_TEXT.requestLink}</a></p>}
      {preview !== null && <PreviewBlock incidentId={incidentId} preview={preview} />}
      {history.ok && attempts.length === 0 && preview === null && <p className={parts.empty}>{INCIDENT_FIX_TEXT.noAttempt}</p>}
      {attempts.map((entry, index) => (
        <AttemptBlock key={entry.kind === "attempt" ? entry.attempt.requestId : `unreadable-${index}`} entry={entry} uploadMissing={data.uploadMissing} />
      ))}
    </>
  );
}

function OutcomeBody({ outcome }: { outcome: IncidentFixScreenOutcome }) {
  switch (outcome.kind) {
    case "invalid_input": return (
      <div className={parts.problem} role="alert">
        <p className={parts.problemTitle}>{UPSTREAM_FAILURE_MESSAGES.invalid_input}</p>
        <p className={parts.problemDetail}>문제의 식별자가 맞지 않습니다 — 목록에서 다시 고르세요. <a href={INCIDENTS_PATH}>{INCIDENT_FIX_TEXT.toIncident}</a></p>
      </div>
    );
    case "off": return (
      <>
        <p className={styles.meta}><BackLinks incidentId={outcome.incidentId} /></p>
        <p className={styles.failure}>{`${INCIDENT_FIX_TEXT.off} — 비었거나 쓸 수 없는 설정: ${outcome.missing.join(" · ")}`}</p>
      </>
    );
    case "screen": return <ScreenBody data={outcome.data} />;
  }
}

export function IncidentFixScreen({ outcome }: { outcome: IncidentFixScreenOutcome }): ReactNode {
  return (
    <main className={styles.main}>
      <div className={parts.heading}>
        <h1 className={parts.title}>{INCIDENT_FIX_TEXT.title}</h1>
      </div>
      <OutcomeBody outcome={outcome} />
    </main>
  );
}
