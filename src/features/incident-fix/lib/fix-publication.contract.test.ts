/** 공개되는 글(제목 · 본문 · 브랜치)과 사람이 본 내용의 지문.
 * - 공개되는 글은 고정 틀뿐이다. Claude 의 까닭과 분석의 글은 입력에 형으로도 없다.
 * - 문제 해시는 키를 쓴 HMAC 이라 짐작하기 쉬운 식별자(errors:llm)를 되짚지 못한다.
 * - 지문은 글마다 `<UTF-8 바이트 수>:<글>\n` 으로 이은 것의 SHA-256 이다. 길이가 붙어 글을 이웃 칸으로 옮겨도 같은 지문이 되지 않는다. */
import { createHash, createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { FixedFile } from "@/features/incident-fix/lib/fix-patch-check";
import { fixFingerprint, fixPublication, incidentHash } from "@/features/incident-fix/lib/fix-publication";

const KEY = "fake-signing-key-for-tests-only-0000000000";
const HASH = "58d84d6f9a02";
const OTHER_HASH = "16b6e6cb0176";
const BASE_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const OTHER_COMMIT = "f".repeat(40);
const REPOSITORY = { owner: "example-owner", name: "llm" };
const FINGERPRINT = "abcdef0123456789".repeat(4);

const API: FixedFile = { path: "wrapper/src/app/api.py", kind: "modified", content: "import os\n# 한글 😀\n" };
const VALIDATE: FixedFile = { path: "wrapper/src/app/validate.py", kind: "modified", content: "" };
const NEW_TEST: FixedFile = { path: `wrapper/src/test/test_incident_${HASH}.py`, kind: "added", content: "def test_incident():\n    assert True\n" };
const FILES: FixedFile[] = [API, VALIDATE, NEW_TEST];

const titleOf = (hash: string) => `fix: 문제 ${hash} 의 수정 제안`;
const bodyOf = (hash: string, baseCommit: string, changedCount: number) => [
  "어드민의 문제 화면에서 요청한 수정 제안이다. 자동으로 만들었고, 병합 전에 사람이 diff 를 읽는다.",
  "",
  `- 문제: ${hash}`,
  `- 기준 커밋: ${baseCommit}`,
  `- 바뀐 파일: ${changedCount}개, 새 테스트 1개`,
  "",
  "원인과 근거는 공개하지 않는다. 어드민의 문제 화면에서 본다.",
].join("\n");

describe("incidentHash", () => {
  it.each([["errors:llm", HASH], ["monitor:front", OTHER_HASH]])("%s 의 고정 벡터(다른 언어로 계산했다)", (incidentId, expected) => {
    expect(incidentHash(KEY, incidentId)).toBe(expected);
    expect(createHmac("sha256", KEY).update(`incident-fix-hash\nv1\n${incidentId}`).digest("hex").slice(0, 12)).toBe(expected);
  });

  it("키가 다르면 다르고, 키 없는 해시와도 다르다", () => {
    expect(incidentHash(`${KEY}1`, "errors:llm")).not.toBe(HASH);
    expect(incidentHash(KEY, "errors:llm")).not.toBe(createHash("sha256").update("errors:llm").digest("hex").slice(0, 12));
  });

  it("한글 식별자도 16진 12자다", () => {
    expect(incidentHash(KEY, "errors:한글")).toBe(createHmac("sha256", KEY).update("incident-fix-hash\nv1\nerrors:한글", "utf8").digest("hex").slice(0, 12));
  });
});

describe("fixPublication", () => {
  const publish = (files: readonly FixedFile[] = FILES) => fixPublication({ hash: HASH, baseCommit: BASE_COMMIT, files: [...files], fingerprint: FINGERPRINT });

  it("제목 · 본문 · 브랜치가 틀과 글자까지 같고 칸은 셋뿐이다", () => {
    expect(publish()).toEqual({ title: titleOf(HASH), body: bodyOf(HASH, BASE_COMMIT, 2), branch: `fix/incident-${HASH}-abcdef01` });
  });

  it("바뀐 파일의 수는 새 테스트를 뺀 것이다", () => {
    expect(publish([API, NEW_TEST]).body).toBe(bodyOf(HASH, BASE_COMMIT, 1));
  });

  it("코드의 글과 경로는 공개되는 글에 들지 않는다", () => {
    const marked = FILES.map((file) => ({ ...file, content: `${file.content}# 코드-표지-글\n` }));
    expect(publish(marked)).toEqual(publish());
    for (const { path } of FILES) expect(JSON.stringify(publish())).not.toContain(path);
  });

  it("까닭과 분석의 글이 들어갈 길이 없다 — 입력의 칸은 넷뿐이고, 억지로 넣어도 나오지 않는다", () => {
    type Field = keyof Parameters<typeof fixPublication>[0];
    const everyField: Record<Field, true> = { hash: true, baseCommit: true, files: true, fingerprint: true };   // 칸이 늘면 형이 맞지 않는다
    expect(Object.keys(everyField)).toHaveLength(4);
    const marker = "비공개-표지-글";
    const forced = {
      hash: HASH, baseCommit: BASE_COMMIT, fingerprint: FINGERPRINT, files: FILES.map((file) => ({ ...file, reason: marker })),
      reason: marker, cause: marker, remedy: marker, evidence: [marker], analysis: { cause: marker }, incidentId: marker, title: marker, body: marker,
    };
    expect(fixPublication(forced)).toEqual(publish());
  });
});

/** 지문의 입력. 제목과 본문은 받지 않는다 — 구현이 해시 · 기준 커밋 · 파일에서 만든다. */
function fingerprintInput(parts: { repository?: typeof REPOSITORY; hash?: string; baseCommit?: string; files?: FixedFile[] } = {}) {
  const { repository = REPOSITORY, hash = HASH, baseCommit = BASE_COMMIT, files = FILES } = parts;
  return { repository, hash, baseCommit, files };
}
type FingerprintParts = Parameters<typeof fingerprintInput>[0];

const fingerprintOf = (parts?: FingerprintParts) => {
  const given = fingerprintInput(parts);
  return fixFingerprint(given);
};

/** 구현과 무관하게 다시 만든 지문. */
function expectedFingerprint(parts?: FingerprintParts): string {
  const { repository, hash, baseCommit, files } = fingerprintInput(parts);
  const changedCount = files.filter((file) => file.kind === "modified").length;
  const sorted = [...files].sort((left, right) => (left.path < right.path ? -1 : 1));
  const texts = ["incident-fix", "v1", `${repository.owner}/${repository.name}`, baseCommit, titleOf(hash), bodyOf(hash, baseCommit, changedCount), String(files.length), ...sorted.flatMap(({ kind, path, content }) => [kind, path, content])];
  return createHash("sha256").update(texts.map((text) => `${new TextEncoder().encode(text).length}:${text}\n`).join(""), "utf8").digest("hex");
}

describe("fixFingerprint", () => {
  it("고정 벡터(다른 언어로 계산했다) — 한글과 이모지의 길이는 UTF-8 바이트다", () => {
    expect(expectedFingerprint()).toBe("be15d4efeebeac0b13a23998a5d37518ee4b3c79576b4347300b8486360268ff");
    expect(fingerprintOf()).toBe("be15d4efeebeac0b13a23998a5d37518ee4b3c79576b4347300b8486360268ff");
  });

  it("파일은 경로의 글자 차례로 잇는다 — 준 차례와 무관하고, 준 배열을 바꾸지 않는다", () => {
    const reversed = [...FILES].reverse();
    expect(fingerprintOf({ files: reversed })).toBe(expectedFingerprint());
    expect(reversed).toEqual([NEW_TEST, VALIDATE, API]);
  });

  it.each([
    ["저장소", { repository: { ...REPOSITORY, name: "other" } }],
    ["기준 커밋", { baseCommit: OTHER_COMMIT }],
    ["문제(제목과 본문)", { hash: OTHER_HASH }],
    ["파일의 종류", { files: [{ ...API, kind: "added" }, VALIDATE, NEW_TEST] }],
    ["경로", { files: [{ ...API, path: "wrapper/src/app/app.py" }, VALIDATE, NEW_TEST] }],
    ["내용의 한 글자", { files: [{ ...API, content: API.content.replace("os", "io") }, VALIDATE, NEW_TEST] }],
    ["끝 줄바꿈", { files: [{ ...API, content: API.content.slice(0, -1) }, VALIDATE, NEW_TEST] }],
    ["파일의 수", { files: [API, NEW_TEST] }],
  ] as [string, FingerprintParts][])("%s이(가) 바뀌면 지문이 바뀌고 다시 만든 값과 같다", (_label, parts) => {
    expect(fingerprintOf(parts)).not.toBe(fingerprintOf());
    expect(fingerprintOf(parts)).toBe(expectedFingerprint(parts));
  });

  it("글을 이웃 칸이나 이웃 파일로 옮겨 붙여도 겹치지 않는다", () => {
    const file = (path: string, content: string, kind: FixedFile["kind"] = "modified"): FixedFile => ({ path, kind, content });
    const swallowed = "8:modified\n1:b\n1:y\n";
    const groups: FixedFile[][] = [
      [file("a", "bc")], [file("ab", "c")], [file("abc", "")], [file("a\nb", "c")], [file("a", "b\nc")],
      [file("a", "x"), file("b", "y")], [file("a", "xy"), file("b", "")], [file("a", ""), file("b", "xy")],
      [file("a", `x\n${swallowed}`)], [file("a", `x${swallowed}`)], [file("a", "xmodifiedby")],
      [file("a", "가")], [file("a", "가\u0000")], [file("a", "\uac00\n")],
    ];
    const fingerprints = groups.map((files) => fingerprintOf({ files }));
    expect(new Set(fingerprints).size).toBe(groups.length);
    expect(fingerprints).toEqual(groups.map((files) => expectedFingerprint({ files })));
  });

  it("브랜치 이름은 지문에 넣지 않는다 — 지문의 앞 8자가 브랜치에 들어간다", () => {
    const fingerprint = fingerprintOf();
    const withBranch = { ...fingerprintInput(), branch: "fix/incident-other" };
    expect(fixFingerprint(withBranch)).toBe(fingerprint);
    expect(fixPublication({ hash: HASH, baseCommit: BASE_COMMIT, files: FILES, fingerprint }).branch).toBe(`fix/incident-${HASH}-${fingerprint.slice(0, 8)}`);
  });

  it("까닭과 분석의 글은 받지 않는다 — 억지로 넣어도 지문이 같다", () => {
    const forced = { ...fingerprintInput(), reason: "비공개-표지-글", cause: "비공개-표지-글", analysis: "비공개-표지-글" };
    expect(fixFingerprint(forced)).toBe(fingerprintOf());
  });
});
