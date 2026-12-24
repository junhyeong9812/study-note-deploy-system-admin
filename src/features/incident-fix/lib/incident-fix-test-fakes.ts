/** 테스트 전용 — 패치 검사의 입력을 만든다: 기준 트리(대상 저장소 llm 의 실제 경로 목록) · 기준 파일 · 고칠 글 · 새 테스트.
 * 비밀값은 모두 지어낸 것이고, 꼴이 실제와 같은 것은 조각을 이어 만든다. */
import { expect } from "vitest";
import type { FixEdit } from "@/features/incident-fix/lib/fix-answer";
import type { FixPatchInput, FixPatchResult } from "@/features/incident-fix/lib/fix-patch-check";
import { fixProfileFor, type FixProfile } from "@/features/incident-fix/lib/fix-profile";

export const INCIDENT_HASH = "0a1b2c3d4e5f";
export const TEST_PATH = `wrapper/src/test/test_incident_${INCIDENT_HASH}.py`;
export const VALIDATE_PATH = "wrapper/src/app/validate.py";
export const CHAT_PATH = "wrapper/src/app/usecase/chat.py";
export const API_PATH = "wrapper/src/app/api.py";
export const LOGGER_PATH = "wrapper/src/app/logger.py";

export function llmProfile(): FixProfile {
  const profile = fixProfileFor("llm");
  if (profile === null) throw new Error("llm 의 프로필이 없다");
  return profile;
}

/** 읽기 목록에 드는 파일 — llm 의 기준 트리에서 옮겼다(글자 차례). */
export const LLM_READABLE_PATHS = [
  "wrapper/pyproject.toml", "wrapper/requirements.txt",
  "wrapper/src/app/__init__.py", "wrapper/src/app/api.py", "wrapper/src/app/app.py", "wrapper/src/app/domain/__init__.py",
  "wrapper/src/app/domain/envelope.py", "wrapper/src/app/domain/prompt.py", "wrapper/src/app/logger.py", "wrapper/src/app/request_id.py",
  "wrapper/src/app/usecase/__init__.py", "wrapper/src/app/usecase/chat.py", "wrapper/src/app/usecase/rewrite.py", "wrapper/src/app/validate.py",
  "wrapper/src/test/usecase/test_rewrite.py",
] as const;

/** 읽기 목록 밖의 파일 — 같은 트리에서. */
export const LLM_OTHER_PATHS = [
  ".github/workflows/deploy.yml", ".github/workflows/pr-check.yml", ".gitignore", "README.md",
  "deploy/nginx/nginx.conf", "deploy/nginx/upstream-blue.conf", "deploy/nginx/upstream-green.conf", "docker-compose.yml",
  "docs/design/wrapper-api.md", "ollama/.env", "wrapper/Dockerfile", "wrapper/requirements-dev.txt",
  "wrapper/src/test/domain/test_envelope.py", "wrapper/src/test/test_api.py", "wrapper/src/test/usecase/test_chat.py",
] as const;

export const LLM_BASE_PATHS: readonly string[] = [...LLM_READABLE_PATHS, ...LLM_OTHER_PATHS];

/** 고칠 수 없는 경로 — 이름과 경로. */
export const UNEDITABLE_PATHS: [string, string][] = [
  ["위로 올라감", "wrapper/src/app/../test/test_api.py"], ["위로 갔다 돌아옴", "wrapper/src/app/../app/api.py"], ["처음부터 위로", "../wrapper/src/app/api.py"],
  ["지금 폴더 조각", "wrapper/src/app/./api.py"], ["절대 경로", "/wrapper/src/app/api.py"], ["빈 조각", "wrapper/src/app//api.py"],
  ["끝의 빗금", "wrapper/src/app/api.py/"], ["폴더 자신", "wrapper/src/app/"], ["빈 글", ""],
  ["역빗금", "wrapper\\src\\app\\api.py"], ["섞인 역빗금", "wrapper/src/app/..\\test\\test_api.py"], ["퍼센트로 적은 점", "wrapper/src/app/%2e%2e/test/test_api.py"],
  ["폴더의 대문자", "wrapper/src/App/api.py"], ["첫 폴더의 대문자", "Wrapper/src/app/api.py"], ["확장자의 대문자", "wrapper/src/app/api.PY"],
  ["끝의 빈칸", "wrapper/src/app/api.py "], ["앞의 빈칸", " wrapper/src/app/api.py"], ["끝의 점", "wrapper/src/app/api.py."],
  ["끝의 줄바꿈", "wrapper/src/app/api.py\n"], ["가운데 줄바꿈", "wrapper/src/app/a\npi.py"], ["가운데 빈칸", "wrapper/src/app/a pi.py"], ["앞에 다른 줄", "wrapper/Dockerfile\nwrapper/src/app/api.py"],
  ["NUL", "wrapper/src/app/api.py\u0000.py"], ["키릴 문자 а", "wrapper/src/app/\u0430pi.py"], ["전각 빗금", "wrapper/src/app\uFF0Fapi.py"],
  ["합친 글자", "wrapper/src/app/caf\u00E9.py"], ["나눈 글자", "wrapper/src/app/cafe\u0301.py"], ["폭 없는 글자", "wrapper/src/app/api\u200B.py"],
  ["앞부분만 같은 폴더", "wrapper/src/app2/api.py"], ["앞부분만 같은 파일", "wrapper/src/app.py"], ["다른 확장자", "wrapper/src/app/api.pyc"], ["확장자 없음", "wrapper/src/app/api"],
  ["점으로 시작하는 파일", "wrapper/src/app/.env"], ["점으로 시작하는 .py", "wrapper/src/app/.secret.py"], ["점으로 시작하는 폴더", "wrapper/src/app/.git/hook.py"],
  ["워크플로", ".github/workflows/pr-check.yml"], ["환경 파일", "ollama/.env"], ["Dockerfile", "wrapper/Dockerfile"], ["compose", "docker-compose.yml"],
  ["배포 설정", "deploy/nginx/nginx.conf"], ["의존성(읽기만)", "wrapper/requirements.txt"], ["개발 의존성", "wrapper/requirements-dev.txt"], ["프로젝트 설정(읽기만)", "wrapper/pyproject.toml"],
  ["기존 테스트", "wrapper/src/test/test_api.py"], ["읽기만 되는 테스트", "wrapper/src/test/usecase/test_rewrite.py"], ["conftest", "wrapper/src/test/conftest.py"],
];

/** 새 테스트 — 주의에 걸리는 낱말이 없는 가장 작은 것. */
export const SIMPLE_TEST = "def test_incident():\n    assert 1 + 1 == 2\n";

export function edit(path: string, oldText: string, newText: string): FixEdit {
  return { path, oldText, newText };
}

export interface PatchParts {
  /** 기준 파일의 내용(나머지 읽기 목록의 파일은 빈 글) */
  base?: Record<string, string>;
  /** 기준 트리에 더 있는 경로 */
  extraBasePaths?: readonly string[];
  edits: FixEdit[];
  newTest?: string;
  testPath?: string;
  analysisTexts?: readonly string[];
  reason?: string;
}

export function patchInput(parts: PatchParts): FixPatchInput {
  const baseFiles = new Map<string, string>(LLM_READABLE_PATHS.map((path) => [path, ""]));
  for (const [path, content] of Object.entries(parts.base ?? {})) baseFiles.set(path, content);
  return {
    profile: llmProfile(),
    baseFiles,
    basePaths: [...new Set([...LLM_BASE_PATHS, ...baseFiles.keys(), ...(parts.extraBasePaths ?? [])])],
    answer: { decision: "fix", reason: parts.reason ?? "고친 까닭", edits: parts.edits, newTest: parts.newTest ?? SIMPLE_TEST },
    testPath: parts.testPath ?? TEST_PATH,
    analysisTexts: parts.analysisTexts ?? [],
  };
}

export type AcceptedPatch = Extract<FixPatchResult, { ok: true }>;

export function accepted(result: FixPatchResult): AcceptedPatch {
  expect(result).toMatchObject({ ok: true });
  return result as AcceptedPatch;
}

/** 거절의 낱말을 본다. 어느 거절이든 싣는 칸은 셋뿐이고 path 는 기준에 있는 경로 · testPath · null 가운데 하나다. */
export function expectRejected(result: FixPatchResult, input: FixPatchInput, reason: string, path?: string | null): void {
  expect(result).toMatchObject({ ok: false, reason });
  expect(Object.keys(result).sort()).toEqual(["ok", "path", "reason"]);
  const rejectedPath = (result as Extract<FixPatchResult, { ok: false }>).path;
  if (rejectedPath !== null) expect([...input.basePaths, input.testPath]).toContain(rejectedPath);
  if (path !== undefined) expect(rejectedPath).toBe(path);
}

/** `<머리> 0` … 꼴의 서로 다른 줄 count 개(줄마다 \n). */
export function numberedLines(prefix: string, count: number): string {
  return Array.from({ length: count }, (_unused, index) => `${prefix}_${index} = ${index}\n`).join("");
}
