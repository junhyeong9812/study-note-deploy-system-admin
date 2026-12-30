/** 수정 제안의 프로필 — 서비스마다 무엇을 읽고 · 고치고 · 만들 수 있는가(순수). 목록에 없는 것은 모두 안 된다.
 * 읽기 목록과 쓰기 목록은 다르다: 읽기만 하는 파일(contextPaths)은 모델에게 보내되 고치지 못한다. 만들 수 있는 것은 코드가 이름을 정한 테스트 하나다. */
import type { DeployService } from "@/features/deploys/lib/deploy-history-query";

/** 저장소 트리의 항목 하나 — sha 는 그 항목의 git 해시. */
export interface TreeEntry {
  path: string;
  mode: string;
  type: string;
  sha: string;
}

export interface FixProfile {
  service: DeployService;
  /** 고칠 수 있는 소스의 폴더(끝에 "/") */
  appRoot: string;
  appExtension: string;
  /** 읽기만 하는 파일 */
  contextPaths: readonly string[];
  /** 새 테스트를 놓는 폴더(끝에 "/") */
  testDirectory: string;
  testExtension: string;
  /** 테스트가 실제로 하나는 있는가(줄마다 본다) */
  testDefinitionPattern: RegExp;
  /** 사람이 읽은 .github/ 의 파일 → blob 해시 */
  githubBlobs: Readonly<Record<string, string>>;
  /** 검사가 무엇을 도는지 정하는 .github/ 밖의 파일 → 사람이 읽은 blob 해시. 빈 글은 "아직 읽지 않음"이라 늘 다르다 */
  pinnedBlobs: Readonly<Record<string, string>>;
  /** 검사가 무엇을 도는지 정하는 파일 */
  checkPaths: readonly string[];
  /** 어느 폴더에 있든 검사를 바꾸는 파일 이름 */
  checkNames: readonly string[];
}

export const FIX_PROFILES: Readonly<Partial<Record<DeployService, FixProfile>>> = {
  llm: {
    service: "llm",
    appRoot: "wrapper/src/app/",
    appExtension: ".py",
    contextPaths: ["wrapper/requirements.txt", "wrapper/pyproject.toml", "wrapper/src/test/usecase/test_rewrite.py"],
    testDirectory: "wrapper/src/test/",
    testExtension: ".py",
    // 한글 이름의 테스트도 센다 — `\w` 는 ASCII 뿐이다
    testDefinitionPattern: /^\s*(?:async\s+)?def\s+test_[\p{L}\p{M}\p{N}_]+\s*\(/u,
    githubBlobs: {
      ".github/workflows/deploy.yml": "e51bdff601338cb0a60a55b02fdf52a4d17de03f",
      ".github/workflows/pr-check.yml": "e3f37d248f5c2ee1022cdea88211fcaf2ed87ee6",
    },
    // 두 파일이 바뀌면 사람이 새 판을 읽은 뒤에 고친다 — 기존 테스트를 새 테스트와 다른 프로세스로 돌리는 것이 이 둘에 있다
    pinnedBlobs: { "wrapper/Dockerfile": "80676efdb6e0784ad79544aaff3b08ed5fc58c38", "wrapper/run_tests.py": "8ccb7b748ce5b370a9ad504c5040e00dd8ffa072" },
    checkPaths: [
      "wrapper/Dockerfile", "wrapper/Dockerfile.dockerignore", "wrapper/.dockerignore",
      "wrapper/requirements.txt", "wrapper/requirements-dev.txt", "wrapper/pyproject.toml", "wrapper/run_tests.py",
    ],
    checkNames: ["conftest.py", "pytest.ini", ".pytest.ini", "tox.ini", "setup.cfg"],
  },
};

export function fixProfileFor(service: string): FixProfile | null {
  return Object.hasOwn(FIX_PROFILES, service) ? FIX_PROFILES[service as DeployService] ?? null : null;
}

/** 조각마다 비어 있지 않고 `.` 으로 시작하지 않는다 — `..` · `.env` · `.github` · 앞의 `/` 는 어느 목록에도 들지 못한다. */
const PLAIN_PATH = /^[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;
/** 보통 파일의 모드 — 심볼릭 링크(120000) · 하위 모듈(160000)은 읽지 않는다. */
const REGULAR_FILE_MODES: ReadonlySet<string> = new Set(["100644", "100755"]);

function isAppSource(profile: FixProfile, path: string): boolean {
  return PLAIN_PATH.test(path) && path.startsWith(profile.appRoot) && path.endsWith(profile.appExtension);
}

/** 읽기 목록 — 기준 트리에서 내용을 읽어도 되는 경로(글자 차례). 내용을 읽기 **전에** 거른다. */
export function readablePaths(profile: FixProfile, entries: readonly { path: string; mode: string; type: string }[]): string[] {
  return entries
    .filter(({ path, mode, type }) => type === "blob" && REGULAR_FILE_MODES.has(mode)
      && (isAppSource(profile, path) || (PLAIN_PATH.test(path) && profile.contextPaths.includes(path))))
    .map(({ path }) => path)
    .sort();
}

/** 고칠 수 있는 경로의 꼴인가(기준에 있는지는 부르는 쪽이 본다). 검사를 바꾸는 이름(conftest.py 등)은 앱 폴더 안에서도 안 된다. */
export function isEditablePath(profile: FixProfile, path: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  return isAppSource(profile, path) && !profile.checkNames.some((checkName) => checkName.toLowerCase() === name);
}

const GITHUB_DIRECTORY = ".github";

/** 검사의 정의가 사람이 읽은 것과 같은가 — `.github/` 아래는 파일이 하나 더 있어도 다르고, 그 밖의 정해진 파일은 저마다 같아야 한다. */
export function pinnedFilesMatch(profile: FixProfile, entries: readonly TreeEntry[]): boolean {
  const githubEntries = entries.filter(({ path, type }) => {
    const lowered = path.toLowerCase();
    return type !== "tree" && (lowered === GITHUB_DIRECTORY || lowered.startsWith(`${GITHUB_DIRECTORY}/`));   // `.github` 자신이 링크인 것도 센다
  });
  return githubEntries.length === Object.keys(profile.githubBlobs).length
    && holdsBlobs(githubEntries, profile.githubBlobs) && holdsBlobs(entries, profile.pinnedBlobs);
}

/** 정해진 경로마다 보통 파일이 꼭 하나 있고 해시가 같은가. 빈 해시는 무엇과도 같지 않다. */
function holdsBlobs(entries: readonly TreeEntry[], blobs: Readonly<Record<string, string>>): boolean {
  return Object.entries(blobs).every(([wantedPath, wantedSha]) => {
    const found = entries.filter(({ path }) => path === wantedPath);
    return wantedSha !== "" && found.length === 1 && found[0].type === "blob" && REGULAR_FILE_MODES.has(found[0].mode) && found[0].sha === wantedSha;
  });
}

const INCIDENT_HASH = /^[0-9a-f]{12}$/;
const LAST_TEST_NUMBER = 9;

/** 새 테스트의 경로 — 이미 있으면 `_2` … `_9`. 모두 찼거나 해시의 꼴이 틀리면 null. 기준의 테스트를 덮지 않게 대소문자를 무시하고 견준다. */
export function incidentTestPath(profile: FixProfile, incidentHash: string, basePaths: readonly string[]): string | null {
  if (!INCIDENT_HASH.test(incidentHash)) return null;
  const taken = new Set(basePaths.map((path) => path.toLowerCase()));
  for (let number = 1; number <= LAST_TEST_NUMBER; number += 1) {
    const path = `${profile.testDirectory}test_incident_${incidentHash}${number === 1 ? "" : `_${number}`}${profile.testExtension}`;
    if (!taken.has(path.toLowerCase())) return path;
  }
  return null;
}
