/** 수정 제안의 서버 쪽 진입 — 화면(GET /incidents/fix) · 보내기(POST /api/incidents/fix). GitHub 은 읽기만 한다.
 * 화면은 저장된 시도와, 올릴 수 있는 가장 최근 것의 "올라갈 것 전부"를 보인다. `&preview=1` 은 main 을 읽어 보낼 글을 그대로 보인다(쓰기 0).
 * 폼은 글이 아니라 서명 값만 싣는다. POST 가 그 값의 기준 커밋과 표지로 글을 다시 만들고, 해시까지 묶은 서명이 맞을 때만 보낸다 — 본 글과 보낸 글이 같다.
 * POST 의 차례(앞이 거절하면 뒤의 호출이 없다): 출처 → 세션 → 본문 → 서명 값의 꼴 · 시각 → 요청할 수 있는가 → 다시 만든 글의 서명 → 한 번만 → 잠금 · 기록 → 303.
 * 꺼져 있으면(FIX_MODE 가 빔) 어느 쪽도 다른 서버와 Redis 를 부르지 않는다. */
import "server-only";
import { randomBytes } from "node:crypto";
import { isAllowedOrigin } from "@/features/auth/lib/origin";
import { requireApiSession, requireSession } from "@/features/auth/server/require-session";
import { GITHUB_API_BASE_URL } from "@/features/deploy-detail/lib/github-client";
import { escapeHtml, readBoundedBody } from "@/features/deploy-redeploy/server/redeploy-accept";
import type { AnalysisAnswer } from "@/features/incident-analysis/lib/analysis-answer";
import { ANALYSIS_BOUNDARY_ATTEMPTS, ANALYSIS_BOUNDARY_BYTES, analysisPromptDigest } from "@/features/incident-analysis/lib/analysis-prompt";
import { latestSucceededAnalysis, redisCommands } from "@/features/incident-analysis/server/incident-analysis";
import { fixAvailability, fixTargetOf, type FixTarget } from "@/features/incident-fix/lib/fix-availability";
import { analysisTextsOf, createFixGeneration, type FixGeneration } from "@/features/incident-fix/lib/fix-generation";
import { checkFixPatch } from "@/features/incident-fix/lib/fix-patch-check";
import { fixProfileFor, incidentTestPath, pinnedFilesMatch, type FixProfile, type TreeEntry } from "@/features/incident-fix/lib/fix-profile";
import { buildFixPrompt } from "@/features/incident-fix/lib/fix-prompt";
import { fixFingerprint, fixPublication, incidentHash } from "@/features/incident-fix/lib/fix-publication";
import {
  createFixRepositoryCache, createFixRepositoryReader, type FixRepositoryCache, type FixRepositoryReader, type PullRequestLink, type RepositorySnapshot,
} from "@/features/incident-fix/lib/fix-repository-reader";
import { createFixRunnerClient } from "@/features/incident-fix/lib/fix-runner-client";
import { createFixStore, type FixEntry, type FixStore } from "@/features/incident-fix/lib/fix-store";
import { issueFixPreviewToken, readFixPreviewToken, verifyFixPreviewToken } from "@/features/incident-fix/lib/fix-tokens";
import {
  FIX_REFUSAL_TEXTS, INCIDENT_FIX_TEXT, fixFileView, incidentFixHref, isFixInProgress, parseIncidentFixQuery, type FixAttemptDetail, type FixAttemptView,
  type FixIncidentState, type FixPreviewState, type FixRefusal, type FixRefusalView, type IncidentFixScreenOutcome,
} from "@/features/incident-fix/lib/incident-fix-screen";
import { longHttpRequest } from "@/features/incident-fix/server/long-http-request";
import { githubRepositoryFor, type GitHubRepository } from "@/features/deploy-detail/lib/github-repository";
import { isIncidentId } from "@/features/incidents/lib/incident-id";
import type { OpenIncident } from "@/features/incidents/lib/incident-list";
import { incidentHref } from "@/features/incidents/lib/incidents-query";
import { lookupIncidentForAction } from "@/features/incidents/lib/incidents-screen";
import { readServerConfig, sessionSigningKey, type ServerConfig } from "@/shared/config/server-config";
import { log } from "@/shared/lib/logger";
import { inRequestScope } from "@/shared/lib/request-id";
import { currentRequestId } from "@/shared/lib/request-scope";
import { NO_STORE_HEADERS, errorResponse } from "@/shared/lib/responses";
import { upstreamFailureLogLine } from "@/shared/lib/screen-responses";
import type { SearchParamsInput } from "@/shared/lib/upstream-result";

/** 본문은 식별자와 서명 값뿐이다. */
export const INCIDENT_FIX_BODY_MAX_BYTES = 8 * 1024;
const FORM_MEDIA_TYPE = "application/x-www-form-urlencoded";
const REQUEST_ID_RANDOM_BYTES = 18;
/** "언제부터"를 모르는 문제(오류 로그)에서 받아들이는 분석의 나이 — 견줄 값이 없어 다른 오류의 분석일 수 있다. */
const ANALYSIS_MAXIMUM_AGE_MILLISECONDS = 24 * 60 * 60 * 1000;

// ---- 프로세스에 하나인 것 ----

interface FixServices {
  store: FixStore;
  generation: FixGeneration;
  repositoryCache: FixRepositoryCache;
  disconnect: () => void;
}

const SERVICES_KEY = Symbol.for("study-note-admin.incident-fix-services");
type GlobalWithServices = typeof globalThis & { [SERVICES_KEY]?: FixServices };

/** 켜져 있을 때만 부른다(처음 부를 때 만든다). */
function fixServices(config: ServerConfig): FixServices {
  const holder = globalThis as GlobalWithServices;
  if (holder[SERVICES_KEY] === undefined) {
    const { redis, disconnect } = redisCommands(config.logRedisUrl);
    const clock = () => Date.now();
    const store = createFixStore({ redis, clock });
    const runner = createFixRunnerClient({ baseUrl: config.claudeRunnerUrl, callSecret: config.claudeRunnerCallSecret, fetch: longHttpRequest });
    const generation = createFixGeneration({
      store, clock, runFix: (prompt, requestId) => runner.runFix(prompt, requestId),
      newRequestId: () => `fix-${randomBytes(REQUEST_ID_RANDOM_BYTES).toString("base64url")}`,
      log: (requestId, message, level) => { void log(requestId, message, level); },
    });
    holder[SERVICES_KEY] = { store, generation, repositoryCache: createFixRepositoryCache(), disconnect };
  }
  return holder[SERVICES_KEY];
}

/** 이 프로세스의 만들기(만들어졌으면) — 테스트 · 종료 로그용. */
export function existingFixGeneration(): FixGeneration | null {
  return (globalThis as GlobalWithServices)[SERVICES_KEY]?.generation ?? null;
}

/** 테스트 전용 — 프로세스의 것을 버린다(다음 부름에서 설정을 다시 읽어 만든다). */
export function resetIncidentFixServices(): void {
  const holder = globalThis as GlobalWithServices;
  holder[SERVICES_KEY]?.disconnect();
  delete holder[SERVICES_KEY];
}

/** SIGTERM 때 도는 만들기의 수를 한 줄로. 한 번도 쓰지 않았으면 남기지 않는다. 기록은 고치지 않는다 — 7분 뒤 "끊김"으로 보인다. */
export function logIncidentFixOnShutdown(): void {
  const generation = existingFixGeneration();
  if (generation === null) return;
  const running = generation.runningCount();
  void log("shutdown", `incident-fix:shutdown running=${running}`, running > 0 ? "warning" : "info");
}

/** 요청마다 새로 — 한 묶음의 기한이 읽기 하나의 수명이다. */
function repositoryReader(config: ServerConfig, repository: GitHubRepository, profile: FixProfile): FixRepositoryReader {
  return createFixRepositoryReader({
    baseUrl: GITHUB_API_BASE_URL, token: config.githubToken, repository, profile, fetch: (input, init) => fetch(input, init), cache: fixServices(config).repositoryCache,
  });
}

function logOutcome(word: string, incidentId: string | null) {
  void log(currentRequestId(), `incident-fix:${word} incident=${incidentId ?? "-"}`, "warning");
}

// ---- 요청할 수 있는가 ----

interface FixSubject {
  incident: OpenIncident;
  target: Extract<FixTarget, { ok: true }>;
  analysis: { requestId: string; answer: AnalysisAnswer };
  hash: string;
}

type SubjectCheck = { incident: FixIncidentState } & ({ ok: true; subject: FixSubject } | { ok: false; reason: FixRefusal });

/** GitHub 을 읽지 않고 아는 조건 — 문제 · 종류 · 서비스 · 분석. */
async function checkSubject(config: ServerConfig, incidentId: string): Promise<SubjectCheck> {
  const found = await lookupIncidentForAction({
    alertUrl: config.alertUrl, alertSecret: config.alertSecret, observeUrl: config.observeUrl, observeSecret: config.observeSecret,
    deployMasterUrl: config.deployMasterUrl, deploySecret: config.deploySecret, fetch: (input, init) => fetch(input, init), now: () => Date.now(),
    logFailure: (cell, failure) => {
      const logLine = upstreamFailureLogLine("incident-fix", cell, failure);
      if (logLine !== null) void log(currentRequestId(), logLine, "warning");
    },
  }, incidentId);
  if (found.kind !== "open") return { incident: { state: found.kind }, ok: false, reason: found.kind };
  const { kindLabel, target: targetName, since } = found.incident;
  const incident: FixIncidentState = { state: "open", kindLabel, target: targetName };
  const target = fixTargetOf(found.incident);
  if (!target.ok) return { incident, ok: false, reason: target.reason };
  const analysis = await latestSucceededAnalysis(incidentId, since);
  if (analysis === null) {
    const isStoreReachable = (await fixServices(config).store.history(incidentId)).ok;   // 읽지 못한 것을 "분석이 없음"이라고 하지 않는다
    return { incident, ok: false, reason: isStoreReachable ? "no_analysis" : "store_unavailable" };
  }
  if (since === null && Date.now() - Date.parse(analysis.startedAt) >= ANALYSIS_MAXIMUM_AGE_MILLISECONDS) return { incident, ok: false, reason: "analysis_too_old" };
  return {
    incident, ok: true,
    subject: { incident: found.incident, target, analysis: { requestId: analysis.requestId, answer: analysis.answer }, hash: incidentHash(sessionSigningKey(), incidentId) },
  };
}

interface FixSource {
  snapshot: RepositorySnapshot;
  testPath: string;
  workflowChanged: boolean;
}

function filePathsOf(entries: readonly TreeEntry[]): string[] {
  return entries.filter(({ type }) => type !== "tree").map(({ path }) => path);
}

/** 저장소를 읽어야 아는 조건. commit 이 null 이면 지금의 main 을 기준으로 삼는다. */
async function checkSource(config: ServerConfig, { target, hash }: FixSubject, commit: string | null): Promise<{ ok: true; source: FixSource } | { ok: false; refusal: FixRefusalView }> {
  const { profile, repository } = target;
  const refuse = (reason: FixRefusal, pullRequest: PullRequestLink | null = null) => ({ ok: false as const, refusal: { reason, pullRequest } });
  const reader = repositoryReader(config, repository, profile);
  const openPullRequest = await reader.openPullRequest(`fix/incident-${hash}-`);
  if (!openPullRequest.ok) return refuse(openPullRequest.reason);
  if (openPullRequest.value !== null) return refuse("open_pull_request", openPullRequest.value);
  const base = commit === null ? await reader.mainCommit() : { ok: true as const, value: commit };
  if (!base.ok) return refuse(base.reason);
  const snapshot = await reader.snapshot(base.value);
  if (!snapshot.ok) return refuse(snapshot.reason);
  const { entries } = snapshot.value;
  const workflowChanged = !pinnedFilesMatch(profile, entries);
  if (workflowChanged && config.fixMode === "pull_request") return refuse("workflow_changed");   // 올리지 못할 답에 하루 상한을 쓰지 않게. propose 는 알리기만 한다
  const testPath = incidentTestPath(profile, hash, filePathsOf(entries));
  if (testPath === null) return refuse("test_name_exhausted");
  return { ok: true, source: { snapshot: snapshot.value, testPath, workflowChanged } };
}

function promptOf({ analysis }: FixSubject, { snapshot, testPath }: FixSource, boundary: string) {
  const { cause, remedy } = analysis.answer;
  return buildFixPrompt({ cause, remedy, files: [...snapshot.files].map(([path, content]) => ({ path, content })), testPath, boundary });
}

/** 서명이 묶는 칸 — 만들 때와 견줄 때가 같은 곳에서 나온다. */
function signedFields(config: ServerConfig, incidentId: string, subject: FixSubject, { snapshot, testPath }: FixSource, boundary: string, prompt: string) {
  return {
    incidentId, incidentSince: subject.incident.since, analysisRequestId: subject.analysis.requestId, baseCommit: snapshot.commit, boundary, testPath,
    promptDigest: analysisPromptDigest(prompt), account: config.adminUser,
  };
}

// ---- 화면 ----

async function previewFor(config: ServerConfig, incidentId: string, subject: FixSubject): Promise<FixPreviewState> {
  const checked = await checkSource(config, subject, null);
  if (!checked.ok) {
    logOutcome(checked.refusal.reason, incidentId);
    return { kind: "refused", refusal: checked.refusal };
  }
  const { source } = checked;
  for (let attempt = 0; attempt < ANALYSIS_BOUNDARY_ATTEMPTS; attempt += 1) {
    const boundary = randomBytes(ANALYSIS_BOUNDARY_BYTES).toString("hex");
    const built = promptOf(subject, source, boundary);
    if (built.ok) {
      const { prompt, characters } = built;
      const token = issueFixPreviewToken(sessionSigningKey(), { ...signedFields(config, incidentId, subject, source, boundary, prompt), issuedAt: Date.now() });
      return { kind: "ready", prompt, characters, token, baseCommit: source.snapshot.commit, testPath: source.testPath, workflowChanged: source.workflowChanged };
    }
    if (built.reason === "too_long") return { kind: "refused", refusal: { reason: "source_too_long", pullRequest: null } };
  }
  return { kind: "no_boundary" };
}

type AttemptEntry = Extract<FixEntry, { kind: "attempt" }>;

/** 저장된 답으로 올라갈 것을 다시 만든다 — 저장된 결과를 믿지 않고 기준 커밋에서 다시 검사한다. */
async function proposalOf(config: ServerConfig, { attempt, answer }: AttemptEntry): Promise<FixAttemptDetail> {
  const profile = fixProfileFor(attempt.service);
  const repository = githubRepositoryFor(attempt.service);
  if (profile === null || repository === null || answer?.decision !== "fix") return { kind: "patch_changed" };
  const { baseCommit, testPath } = attempt;
  const read = await repositoryReader(config, repository, profile).snapshot(baseCommit);
  if (!read.ok) return { kind: "source_failed", reason: read.reason };
  const { entries, files: baseFiles } = read.value;
  const patch = checkFixPatch({ profile, baseFiles, basePaths: filePathsOf(entries), answer, testPath, analysisTexts: analysisTextsOf(attempt.analysis.answer) });
  if (!patch.ok) return { kind: "patch_changed" };
  const { files, cautions, addedLines, removedLines } = patch;
  const publicationInput = { hash: incidentHash(sessionSigningKey(), attempt.incidentId), baseCommit, files };
  const views = files.map((file) => fixFileView(file, file.kind === "added" ? null : baseFiles.get(file.path) ?? null, cautions));
  return {
    kind: "proposal",
    view: {
      repository: `${repository.owner}/${repository.name}`, baseCommit, cautions, addedLines, removedLines,
      publication: fixPublication({ ...publicationInput, fingerprint: fixFingerprint({ ...publicationInput, repository }) }),
      appFiles: views.filter(({ kind }) => kind === "modified"), newTest: views.find(({ kind }) => kind === "added")!,   // 패치 검사가 새 테스트 하나를 늘 싣는다
      workflowChanged: !pinnedFilesMatch(profile, entries),
    },
  };
}

async function pullRequestOf(config: ServerConfig, { attempt }: AttemptEntry): Promise<FixAttemptDetail> {
  const profile = fixProfileFor(attempt.service);
  const repository = githubRepositoryFor(attempt.service);
  const link = attempt.upload?.pullRequest ?? null;
  if (profile === null || repository === null || link === null) return { kind: "pull_request", view: null, check: null };
  const reader = repositoryReader(config, repository, profile);
  const view = await reader.pullRequest(link.number);
  if (!view.ok) return { kind: "pull_request", view: null, check: null };
  const check = await reader.testCheck(view.value.headCommit);
  return { kind: "pull_request", view: view.value, check: check.ok ? check.value : null };
}

const UPLOADABLE_STATUSES: ReadonlySet<string> = new Set(["ready", "upload_failed", "upload_interrupted"]);

/** 시도마다의 보이는 것. GitHub 은 가장 최근의 올릴 수 있는 것과 가장 최근의 PR 에만 읽는다. 도는 중이면 읽지 않는다 — 5초마다 다시 읽는 화면이다. */
async function attemptViews(config: ServerConfig, entries: readonly FixEntry[]): Promise<FixAttemptView[]> {
  const attempts = entries.filter((entry): entry is AttemptEntry => entry.kind === "attempt");
  const isBusy = attempts.some(({ status }) => isFixInProgress(status));
  const uploadable = isBusy ? undefined : attempts.find(({ status }) => UPLOADABLE_STATUSES.has(status));
  const opened = isBusy ? undefined : attempts.find(({ status }) => status === "opened");
  return Promise.all(entries.map(async (entry): Promise<FixAttemptView> => {
    if (entry.kind === "unreadable") return entry;
    if (entry === uploadable) return { ...entry, detail: await proposalOf(config, entry) };
    if (entry === opened) return { ...entry, detail: await pullRequestOf(config, entry) };
    return { ...entry, detail: { kind: "none" } };
  }));
}

/** 화면 — 세션이 없으면 /login. 입력이 틀리거나 꺼져 있으면 다른 서버를 부르지 않는다. */
export async function loadIncidentFixScreen(input: SearchParamsInput): Promise<IncidentFixScreenOutcome> {
  return inRequestScope(async () => {
    await requireSession();
    const parsed = parseIncidentFixQuery(input);
    if (!parsed.ok) return { kind: "invalid_input" };
    const { incidentId, preview } = parsed.query;
    const config = readServerConfig();
    const availability = fixAvailability(config);
    if (!availability.propose) return { kind: "off", incidentId, missing: availability.missing };
    const [checked, history] = await Promise.all([checkSubject(config, incidentId), fixServices(config).store.history(incidentId)]);
    const isBusy = history.ok && history.entries.some((entry) => entry.kind === "attempt" && isFixInProgress(entry.status));
    const canPreview = preview && checked.ok && history.ok && !isBusy;
    const [previewState, attempts] = await Promise.all([
      canPreview ? previewFor(config, incidentId, checked.subject) : null,
      history.ok && !canPreview ? attemptViews(config, history.entries) : [],   // 미리보기는 보낼 글 하나에만 — 읽기 한도를 아낀다
    ]);
    return {
      kind: "screen",
      data: {
        checkedAt: new Date().toISOString(), incidentId, incident: checked.incident, refusal: checked.ok ? null : { reason: checked.reason, pullRequest: null },
        openedAsPreview: preview, preview: previewState, history: history.ok ? { ok: true, attempts } : { ok: false }, uploadMissing: availability.missing,
      },
    };
  });
}

// ---- 보내기 ----

/** urlencoded 본문의 두 칸 — 하나씩 · 식별자의 꼴. 아니면 null. */
async function readStartForm(request: Request): Promise<{ incidentId: string; token: string } | null> {
  if ((request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase() !== FORM_MEDIA_TYPE) {
    request.body?.cancel().catch(() => undefined);
    return null;
  }
  const bytes = await readBoundedBody(request, INCIDENT_FIX_BODY_MAX_BYTES);
  if (bytes === null) return null;
  let fields: URLSearchParams;
  try {
    fields = new URLSearchParams(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
  const incidentIds = fields.getAll("incident");
  const tokens = fields.getAll("preview");
  return incidentIds.length === 1 && tokens.length === 1 && isIncidentId(incidentIds[0]) ? { incidentId: incidentIds[0], token: tokens[0] } : null;
}

/** 거절 화면 — 스크립트 없는 최소한의 HTML. */
function refusalPage(status: number, word: string, detail: string, incidentId: string | null, link: PullRequestLink | null = null): Response {
  logOutcome(word, incidentId);
  const toIncident = `<a href="${escapeHtml(incidentHref(incidentId))}">${INCIDENT_FIX_TEXT.toIncident}</a>`;
  const back = incidentId === null ? toIncident : `<a href="${escapeHtml(incidentFixHref(incidentId))}">${INCIDENT_FIX_TEXT.toFix}</a> · ${toIncident}`;
  const pullRequest = link === null ? "" : `<p><a href="${escapeHtml(link.url)}" rel="noreferrer">PR #${link.number}</a></p>`;
  const html = "<!doctype html><html lang=\"ko\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
    + "<title>수정하기 · study-note 어드민</title></head>"
    + "<body style=\"font-family: system-ui, sans-serif; line-height: 1.6; margin: 0;\"><main style=\"max-width: 40rem; margin: 0 auto; padding: 1.5rem 1rem;\">"
    + `<h1 style="font-size: 1.25rem;">수정을 요청하지 않았습니다</h1><p>${escapeHtml(detail)}</p>${pullRequest}<p>${back}</p>`
    + "</main></body></html>";
  return new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8", ...NO_STORE_HEADERS } });
}

const RUN_LOOKUP_ATTEMPTS = 3;
const RUN_LOOKUP_INTERVAL_MILLISECONDS = 100;

/** 잠금을 쥔 쪽의 시도가 화면에 보이는가 — 잠금만 남았으면 보일 것이 없다. 방금 잡은 쪽은 아직 적는 중일 수 있어 몇 번 본다. */
async function isRunVisible(store: FixStore, incidentId: string): Promise<boolean> {
  for (let attempt = 1; ; attempt += 1) {
    const history = await store.history(incidentId);
    if (history.ok && history.entries.some((entry) => entry.kind === "attempt" && isFixInProgress(entry.status))) return true;
    if (attempt === RUN_LOOKUP_ATTEMPTS) return false;
    await new Promise((resolve) => { setTimeout(resolve, RUN_LOOKUP_INTERVAL_MILLISECONDS); });
  }
}

export async function incidentFixStartResponse(request: Request): Promise<Response> {
  return inRequestScope(async () => {
    const config = readServerConfig();
    if (!isAllowedOrigin(request.headers.get("origin"), config.adminOrigin)) {
      logOutcome("origin_rejected", null);
      return errorResponse(403, "origin_rejected");
    }
    const session = await requireApiSession();
    if (session instanceof Response) return session;
    const form = await readStartForm(request);
    if (form === null) return refusalPage(400, "malformed", INCIDENT_FIX_TEXT.malformed, null);
    const { incidentId, token } = form;
    const refuse = (status: number, word: string, detail: string) => refusalPage(status, word, detail, incidentId);

    // 서명은 글을 다시 만들어야 볼 수 있다 — 꼴과 시각만 먼저
    const reading = readFixPreviewToken(token, Date.now());
    if (!reading.ok) {
      if (reading.reason === "malformed") return refuse(400, "malformed", INCIDENT_FIX_TEXT.malformed);
      return reading.reason === "expired" ? refuse(409, "preview_expired", INCIDENT_FIX_TEXT.previewExpired) : refuse(409, "stale_preview", INCIDENT_FIX_TEXT.stalePreview);
    }

    const availability = fixAvailability(config);
    if (!availability.propose) return refuse(503, "not_configured", `${INCIDENT_FIX_TEXT.off}(${availability.missing.join(" · ")})`);
    const checked = await checkSubject(config, incidentId);
    if (!checked.ok) return refuse(checked.reason === "store_unavailable" ? 503 : 409, checked.reason, FIX_REFUSAL_TEXTS[checked.reason]);
    const { subject } = checked;
    const sourceCheck = await checkSource(config, subject, reading.baseCommit);
    if (!sourceCheck.ok) {
      const { reason, pullRequest } = sourceCheck.refusal;
      return refusalPage(409, reason, FIX_REFUSAL_TEXTS[reason], incidentId, pullRequest);
    }
    const { source } = sourceCheck;
    const { snapshot, testPath } = source;

    const built = promptOf(subject, source, reading.boundary);
    if (!built.ok) {
      return built.reason === "too_long" ? refuse(409, "source_too_long", FIX_REFUSAL_TEXTS.source_too_long) : refuse(409, "stale_preview", INCIDENT_FIX_TEXT.stalePreview);
    }
    const { prompt, characters } = built;
    const signature = verifyFixPreviewToken(token, sessionSigningKey(), signedFields(config, incidentId, subject, source, reading.boundary, prompt), Date.now());
    if (!signature.ok) {
      return signature.reason === "expired" ? refuse(409, "preview_expired", INCIDENT_FIX_TEXT.previewExpired) : refuse(409, "stale_preview", INCIDENT_FIX_TEXT.stalePreview);
    }

    const { store, generation } = fixServices(config);
    const claim = await store.claimToken(token);
    if (claim === "used") return refuse(409, "preview_used", INCIDENT_FIX_TEXT.previewUsed);
    if (claim === "store_unavailable") return refuse(503, "store_unavailable", INCIDENT_FIX_TEXT.storeUnavailable);
    const { profile } = subject.target;
    const started = await generation.start({
      incidentId, incidentSince: subject.incident.since, requestedBy: `admin:${config.adminUser}`, service: profile.service, baseCommit: snapshot.commit, testPath,
      analysis: subject.analysis, prompt, characters, source: { profile, baseFiles: snapshot.files, basePaths: filePathsOf(snapshot.entries) },
    });
    if (started.kind === "store_unavailable") return refuse(503, "store_unavailable", INCIDENT_FIX_TEXT.startFailed);
    if (started.kind === "already_running" && !await isRunVisible(store, incidentId)) return refuse(409, "lock_held", INCIDENT_FIX_TEXT.lockHeld);
    return new Response(null, { status: 303, headers: { Location: incidentFixHref(incidentId), ...NO_STORE_HEADERS } });
  });
}
