/** 대상 저장소의 프로필 · 읽기 목록과 쓰기 목록 · 새 테스트의 이름.
 * 계약: 설계(2026-12-24 incident-fix-pr) 부록 가.1 · 가.2 · 불변식 X-3 · X-4.
 * - 읽기와 쓰기는 다른 목록이다. 읽기만 되는 파일은 고칠 수 없다.
 * - 경로의 글자는 `[A-Za-z0-9._/-]` 뿐이고 조각은 비지 않으며 `.` 으로 시작하지 않는다.
 * - 새 테스트의 이름은 코드가 정하고 기준에 있는 이름을 피한다(_2 … _9, 다 차면 null). */
import { describe, expect, it } from "vitest";
import { DEPLOY_SERVICES } from "@/features/deploys/lib/deploy-history-query";
import { fixProfileFor, incidentTestPath, isEditablePath, readablePaths, type FixProfile } from "@/features/incident-fix/lib/fix-profile";
import { INCIDENT_HASH, LLM_BASE_PATHS, LLM_OTHER_PATHS, LLM_READABLE_PATHS, TEST_PATH, UNEDITABLE_PATHS, llmProfile } from "@/features/incident-fix/lib/incident-fix-test-fakes";

const profileForName = fixProfileFor as (service: string) => FixProfile | null;
const regularFile = (path: string) => ({ path, mode: "100644", type: "blob" });
const numberedTestPath = (suffix: string) => `wrapper/src/test/test_incident_${INCIDENT_HASH}${suffix}.py`;

describe("프로필", () => {
  it("llm 의 값은 사람이 읽고 정한 것과 글자까지 같다", () => {
    expect(llmProfile()).toEqual({
      service: "llm",
      appRoot: "wrapper/src/app/",
      appExtension: ".py",
      contextPaths: ["wrapper/requirements.txt", "wrapper/pyproject.toml", "wrapper/src/test/usecase/test_rewrite.py"],
      testDirectory: "wrapper/src/test/",
      testExtension: ".py",
      testDefinitionPattern: /^\s*(?:async\s+)?def\s+test_[\p{L}\p{M}\p{N}_]+\s*\(/u,
      githubBlobs: {
        ".github/workflows/deploy.yml": "e51bdff601338cb0a60a55b02fdf52a4d17de03f",
        ".github/workflows/pr-check.yml": "e3f37d248f5c2ee1022cdea88211fcaf2ed87ee6",
      },
      pinnedBlobs: { "wrapper/Dockerfile": "80676efdb6e0784ad79544aaff3b08ed5fc58c38", "wrapper/run_tests.py": "8ccb7b748ce5b370a9ad504c5040e00dd8ffa072" },
      checkPaths: ["wrapper/Dockerfile", "wrapper/Dockerfile.dockerignore", "wrapper/.dockerignore", "wrapper/requirements.txt", "wrapper/requirements-dev.txt", "wrapper/pyproject.toml", "wrapper/run_tests.py"],
      checkNames: ["conftest.py", "pytest.ini", ".pytest.ini", "tox.ini", "setup.cfg"],
    });
  });

  it.each(DEPLOY_SERVICES.filter((service) => service !== "llm"))("다른 서비스 %s 는 null", (service) => {
    expect(fixProfileFor(service)).toBeNull();
  });

  it.each(["constructor", "__proto__", "toString", "hasOwnProperty", "LLM", "llm ", ""])("목록에 없는 이름 %j 는 null", (name) => {
    expect(profileForName(name)).toBeNull();
  });
});

describe("읽기 목록", () => {
  it("llm 의 기준 트리에서 앱 소스와 정해진 세 파일만, 글자 차례로 — ollama/.env 는 들지 않는다", () => {
    const entries = [...LLM_BASE_PATHS].reverse().map(regularFile);
    const paths = readablePaths(llmProfile(), entries);
    expect(paths).toEqual(LLM_READABLE_PATHS);
    for (const other of LLM_OTHER_PATHS) expect(paths).not.toContain(other);
  });

  it("보통 파일의 두 모드(100644 · 100755)만 — 심볼릭 링크 · 하위 모듈 · 폴더는 빠진다", () => {
    expect(readablePaths(llmProfile(), [
      { path: "wrapper/src/app/plain.py", mode: "100644", type: "blob" },
      { path: "wrapper/src/app/runnable.py", mode: "100755", type: "blob" },
      { path: "wrapper/src/app/link.py", mode: "120000", type: "blob" },
      { path: "wrapper/src/app/module.py", mode: "160000", type: "commit" },
      { path: "wrapper/src/app/folder.py", mode: "040000", type: "tree" },
      { path: "wrapper/requirements.txt", mode: "120000", type: "blob" },
    ])).toEqual(["wrapper/src/app/plain.py", "wrapper/src/app/runnable.py"]);
  });

  it("정해진 파일이 기준에 없으면 그냥 빠진다 · 빈 트리는 빈 목록", () => {
    expect(readablePaths(llmProfile(), [regularFile("wrapper/pyproject.toml"), regularFile("wrapper/src/app/api.py")]))
      .toEqual(["wrapper/pyproject.toml", "wrapper/src/app/api.py"]);
    expect(readablePaths(llmProfile(), [])).toEqual([]);
  });

  it.each([
    "wrapper/src/app/.env.py", "wrapper/src/app/.hidden/api.py", "wrapper/src/app/../test/test_api.py", "wrapper/src/app//api.py",
    "wrapper/src/app/api.txt", "wrapper/src/app2/api.py", "wrapper/src/app/한글.py", "wrapper/src/app/a b.py",
  ])("꼴이나 자리가 틀린 %j 는 트리에 있어도 빠진다", (path) => {
    expect(readablePaths(llmProfile(), [regularFile(path)])).toEqual([]);
  });

  it("받은 배열을 바꾸지 않는다", () => {
    const entries = Object.freeze([...LLM_BASE_PATHS].reverse().map((path) => Object.freeze(regularFile(path))));
    expect(() => readablePaths(llmProfile(), entries)).not.toThrow();
  });
});

describe("쓰기 목록 — 고치기", () => {
  it.each(LLM_READABLE_PATHS.filter((path) => path.startsWith("wrapper/src/app/")))("앱 소스 %s", (path) => {
    expect(isEditablePath(llmProfile(), path)).toBe(true);
  });

  it("허락된 글자(빼기 · 밑줄 · 가운데 점 · 숫자)는 된다", () => {
    expect(isEditablePath(llmProfile(), "wrapper/src/app/a-b_c.v2/Name3.py")).toBe(true);
  });

  it.each(UNEDITABLE_PATHS)("%s — %j 는 아니다", (_label, path) => {
    expect(isEditablePath(llmProfile(), path)).toBe(false);
  });
});

describe("쓰기 목록 — 만들기(새 테스트의 이름)", () => {
  it("처음이면 번호가 없다", () => {
    expect(incidentTestPath(llmProfile(), INCIDENT_HASH, LLM_BASE_PATHS)).toBe(TEST_PATH);
  });

  it("같은 문제의 두 번째부터 아홉 번째까지 _2 … _9", () => {
    const basePaths = [...LLM_BASE_PATHS, numberedTestPath("")];
    for (let number = 2; number <= 9; number += 1) {
      const next = incidentTestPath(llmProfile(), INCIDENT_HASH, basePaths);
      expect(next).toBe(numberedTestPath(`_${number}`));
      basePaths.push(numberedTestPath(`_${number}`));
    }
    expect(incidentTestPath(llmProfile(), INCIDENT_HASH, basePaths)).toBeNull();
  });

  it("처음 비는 이름을 쓴다 — 가운데가 비었으면 그것을, 번호 없는 이름이 비었으면 그것을", () => {
    expect(incidentTestPath(llmProfile(), INCIDENT_HASH, [numberedTestPath(""), numberedTestPath("_3")])).toBe(numberedTestPath("_2"));
    expect(incidentTestPath(llmProfile(), INCIDENT_HASH, [numberedTestPath("_2")])).toBe(numberedTestPath(""));
  });

  it("대소문자만 다른 이름도 있는 것으로 본다", () => {
    expect(incidentTestPath(llmProfile(), INCIDENT_HASH, [numberedTestPath("").toUpperCase()])).toBe(numberedTestPath("_2"));
    expect(incidentTestPath(llmProfile(), INCIDENT_HASH, [numberedTestPath(""), `wrapper/src/test/Test_Incident_${INCIDENT_HASH}_2.py`])).toBe(numberedTestPath("_3"));
  });

  it("다른 문제의 테스트는 이름을 차지하지 않는다", () => {
    expect(incidentTestPath(llmProfile(), INCIDENT_HASH, ["wrapper/src/test/test_incident_ffffffffffff.py"])).toBe(TEST_PATH);
  });

  it.each([
    ["11자", "0a1b2c3d4e5"], ["13자", "0a1b2c3d4e5f0"], ["대문자", "0A1B2C3D4E5F"], ["16진수 밖", "0a1b2c3d4e5g"], ["빈 글", ""],
    ["끝의 줄바꿈", "0a1b2c3d4e5f\n"], ["경로", "../../app/ap"], ["전각 숫자", "\uFF10a1b2c3d4e5f"],
  ])("해시의 꼴이 틀리면 null — %s", (_label, incidentHash) => {
    expect(incidentTestPath(llmProfile(), incidentHash, [])).toBeNull();
  });
});
