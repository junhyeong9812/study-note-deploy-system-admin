/** 읽기 목록 · 쓰기 목록 · 새 테스트의 이름. 읽을 수 있다 ≠ 고칠 수 있다. 목록에 없는 것은 모두 안 된다. */
import { describe, expect, it } from "vitest";
import { FIX_PROFILES, fixProfileFor, incidentTestPath, isEditablePath, pinnedFilesMatch, readablePaths, type FixProfile, type TreeEntry } from "@/features/incident-fix/lib/fix-profile";

const profile = fixProfileFor("llm")!;
const HASH = "0123456789ab";
const FIRST = `wrapper/src/test/test_incident_${HASH}.py`;
const file = (path: string, mode = "100644", type = "blob") => ({ path, mode, type });

describe("fixProfileFor", () => {
  it.each(["backend", "constructor", "__proto__", "LLM", ""])("%s → null", (service) => {
    expect(fixProfileFor(service)).toBeNull();
  });
});

describe("readablePaths", () => {
  it("앱 소스와 읽기만 하는 파일만, 글자 차례로 — 비밀 파일 · 워크플로 · 다른 테스트는 빠진다", () => {
    expect(readablePaths(profile, [
      file("wrapper/src/app/usecase/chat.py"), file("wrapper/requirements.txt"), file("wrapper/src/app/api.py", "100755"),
      file("ollama/.env"), file(".github/workflows/deploy.yml"), file("wrapper/Dockerfile"), file("wrapper/src/test/test_api.py"),
      file("wrapper/src/app/notes.md"), file("wrapper/src/app/.env.py"), file("wrapper/src/app/../../secret.py"), file("wrapper/src/application/x.py"),
    ])).toEqual(["wrapper/requirements.txt", "wrapper/src/app/api.py", "wrapper/src/app/usecase/chat.py"]);
  });

  it("보통 파일이 아니면(심볼릭 링크 · 하위 모듈 · 폴더) 읽지 않는다 — 읽기만 하는 파일도 같다", () => {
    expect(readablePaths(profile, [
      file("wrapper/src/app/link.py", "120000"), file("wrapper/src/app/module.py", "160000", "commit"), file("wrapper/src/app/folder.py", "040000", "tree"),
      file("wrapper/requirements.txt", "120000"),
    ])).toEqual([]);
  });
});

it("readablePaths — 모드가 보통 파일이어도 blob 이 아니면 읽지 않는다", () => {
  expect(readablePaths(profile, [file("wrapper/src/app/api.py", "100644", "commit"), file("wrapper/src/app/api.py", "100644", "tree")])).toEqual([]);
});

describe("isEditablePath", () => {
  it("프로필의 checkNames 에 대문자가 있어도 막는다", () => {
    expect(isEditablePath({ ...profile, checkNames: ["Settings.py"] }, "wrapper/src/app/settings.py")).toBe(false);
  });

  it("앱 소스만", () => {
    expect(isEditablePath(profile, "wrapper/src/app/usecase/chat.py")).toBe(true);
  });

  it.each([
    "wrapper/requirements.txt", "wrapper/src/test/usecase/test_rewrite.py", "wrapper/src/app/../test/test_api.py", "wrapper/src/app//api.py",
    "/wrapper/src/app/api.py", "wrapper/src/app/api.py\n", "wrapper/src/app/аpi.py", "Wrapper/src/app/api.py", "wrapper/src/app/conftest.py", "wrapper/src/app/Conftest.py", "",
  ])("%j 는 안 된다", (path) => {
    expect(isEditablePath(profile, path)).toBe(false);
  });
});

describe("incidentTestPath", () => {
  it("비어 있으면 첫 이름, 있으면(대소문자만 달라도) 다음 번호", () => {
    expect(incidentTestPath(profile, HASH, [])).toBe(FIRST);
    expect(incidentTestPath(profile, HASH, [FIRST.replace("test_incident", "Test_Incident")])).toBe(FIRST.replace(".py", "_2.py"));
  });

  it("_9 까지 모두 있으면 null", () => {
    const taken = [FIRST, ...[2, 3, 4, 5, 6, 7, 8].map((number) => FIRST.replace(".py", `_${number}.py`))];
    expect(incidentTestPath(profile, HASH, taken)).toBe(FIRST.replace(".py", "_9.py"));
    expect(incidentTestPath(profile, HASH, [...taken, FIRST.replace(".py", "_9.py")])).toBeNull();
  });

  it.each(["", "0123456789a", "0123456789AB", "0123456789ab\n", "../../../../x"])("해시의 꼴이 틀림 %j → null", (hash) => {
    expect(incidentTestPath(profile, hash, [])).toBeNull();
  });
});

describe("pinnedFilesMatch", () => {
  const DOCKERFILE_SHA = "a".repeat(40);
  const RUNNER_SHA = "b".repeat(40);
  const readProfile: FixProfile = { ...profile, pinnedBlobs: { "wrapper/Dockerfile": DOCKERFILE_SHA, "wrapper/run_tests.py": RUNNER_SHA } };
  const blob = (path: string, sha: string, mode = "100644", type = "blob"): TreeEntry => ({ path, mode, type, sha });
  const workflows = Object.entries(profile.githubBlobs).map(([path, sha]) => blob(path, sha));
  const definitions = [blob("wrapper/Dockerfile", DOCKERFILE_SHA), blob("wrapper/run_tests.py", RUNNER_SHA, "100755")];
  const folders = [blob(".github", "c".repeat(40), "040000", "tree"), blob(".github/workflows", "d".repeat(40), "040000", "tree")];
  const matching = [...folders, ...workflows, ...definitions, blob("README.md", "e".repeat(40))];
  const replaced = (path: string, change: Partial<TreeEntry>) => matching.map((entry) => (entry.path === path ? { ...entry, ...change } : entry));

  it("모두 사람이 읽은 것과 같으면 참 — 폴더와 다른 파일은 보지 않는다", () => {
    expect(pinnedFilesMatch(readProfile, matching)).toBe(true);
  });

  it("해시를 아직 넣지 않은 지금의 프로필은 늘 거짓 — 해시가 빈 항목과도 같지 않다", () => {
    expect(pinnedFilesMatch(profile, matching)).toBe(false);
    expect(pinnedFilesMatch(profile, matching.map((entry) => (entry.path.startsWith("wrapper/") ? { ...entry, sha: "" } : entry)))).toBe(false);
  });

  it.each([
    [".github/workflows/extra.yml", "100644", "blob"], [".github/CODEOWNERS", "100644", "blob"], [".GitHub/workflows/x.yml", "100644", "blob"],
    [".github/link", "120000", "blob"], [".github/module", "160000", "commit"], [".GITHUB", "120000", "blob"],
  ])(".github 에 %s(%s) 가 하나 더 있으면 거짓", (path, mode, type) => {
    expect(pinnedFilesMatch(readProfile, [...matching, blob(path, "f".repeat(40), mode, type)])).toBe(false);
  });

  it.each([".github/workflows/deploy.yml", "wrapper/Dockerfile", "wrapper/run_tests.py"])("%s 가 없음 · 해시가 다름 · 링크 · blob 아님 → 거짓", (path) => {
    expect(pinnedFilesMatch(readProfile, matching.filter((entry) => entry.path !== path))).toBe(false);
    expect(pinnedFilesMatch(readProfile, replaced(path, { sha: "0".repeat(40) }))).toBe(false);
    expect(pinnedFilesMatch(readProfile, replaced(path, { mode: "120000" }))).toBe(false);
    expect(pinnedFilesMatch(readProfile, replaced(path, { type: "commit" }))).toBe(false);
  });

  it("한 워크플로가 빠지고 다른 것이 두 번 들어 수만 맞으면 거짓", () => {
    expect(pinnedFilesMatch(readProfile, [workflows[0], workflows[0], ...definitions])).toBe(false);
  });
});

it("테스트 폴더는 프로필마다 다르다 — 새 테스트의 경로로 프로필을 되찾을 수 있다", () => {
  const directories = Object.values(FIX_PROFILES).map(({ testDirectory }) => testDirectory);
  for (const [index, directory] of directories.entries()) {
    expect(directories.filter((other, otherIndex) => otherIndex !== index && other.startsWith(directory))).toEqual([]);
  }
});
