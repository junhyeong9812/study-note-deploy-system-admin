/** 공개되는 글 · 지문 — 고정 틀, 지문이 묶는 것, 글의 경계. */
import { createHash, createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { FixedFile } from "@/features/incident-fix/lib/fix-patch-check";
import { fixFingerprint, fixPublication, incidentHash } from "@/features/incident-fix/lib/fix-publication";
import { API_PATH, CHAT_PATH, INCIDENT_HASH, TEST_PATH } from "@/features/incident-fix/lib/incident-fix-test-fakes";

const KEY = "fake-signing-key-for-tests-only-0000000000";
const BASE_COMMIT = "a".repeat(40);
const repository = { owner: "example-owner", name: "example-repository" };
const files: FixedFile[] = [
  { path: API_PATH, kind: "modified", content: "값 = 1\n" }, { path: CHAT_PATH, kind: "modified", content: "b = 2\n" },
  { path: TEST_PATH, kind: "added", content: "def test_incident():\n    assert True\n" },
];
const input = { repository, hash: INCIDENT_HASH, baseCommit: BASE_COMMIT, files };

const TITLE = `fix: 문제 ${INCIDENT_HASH} 의 수정 제안`;
const BODY = `어드민의 문제 화면에서 요청한 수정 제안이다. 자동으로 만들었고, 병합 전에 사람이 diff 를 읽는다.

- 문제: ${INCIDENT_HASH}
- 기준 커밋: ${BASE_COMMIT}
- 바뀐 파일: 2개, 새 테스트 1개

원인과 근거는 공개하지 않는다. 어드민의 문제 화면에서 본다.`;

describe("incidentHash", () => {
  it("키로 만든 HMAC 의 앞 12자 — 키나 문제가 다르면 다르다", () => {
    expect(incidentHash(KEY, "errors:llm")).toBe(createHmac("sha256", KEY).update("incident-fix-hash\nv1\nerrors:llm").digest("hex").slice(0, 12));
    expect(incidentHash(`${KEY}x`, "errors:llm")).not.toBe(incidentHash(KEY, "errors:llm"));
    expect(incidentHash(KEY, "errors:front")).not.toBe(incidentHash(KEY, "errors:llm"));
  });

  it("빈 키로는 만들지 않는다", () => {
    expect(() => incidentHash(" ", "errors:llm")).toThrow();
  });
});

describe("fixPublication", () => {
  it("제목 · 본문은 고정 틀이고 브랜치는 문제 해시와 지문의 앞 8자다", () => {
    expect(fixPublication({ hash: INCIDENT_HASH, baseCommit: BASE_COMMIT, files, fingerprint: "0123456789".repeat(6) + "abcd" }))
      .toEqual({ title: TITLE, body: BODY, branch: `fix/incident-${INCIDENT_HASH}-01234567` });
  });

  it("받은 객체에 까닭이나 분석의 글이 섞여 와도 공개되는 글에 없다", () => {
    const withPrivateText = { ...input, fingerprint: "f".repeat(64), reason: "PRIVATE-MARK", cause: "PRIVATE-MARK" };
    expect(JSON.stringify(fixPublication(withPrivateText))).not.toContain("PRIVATE-MARK");
  });
});

describe("fixFingerprint", () => {
  it("정해진 글들을 바이트 수와 함께 이은 것의 SHA-256 이다", () => {
    const texts = ["incident-fix", "v1", "example-owner/example-repository", BASE_COMMIT, TITLE, BODY, "3", ...files.flatMap(({ kind, path, content }) => [kind, path, content])];
    const joined = texts.map((text) => `${Buffer.byteLength(text, "utf8")}:${text}\n`).join("");
    expect(fixFingerprint(input)).toBe(createHash("sha256").update(joined, "utf8").digest("hex"));
  });

  it("파일의 차례와 무관하고 받은 배열을 바꾸지 않는다", () => {
    const reversed = Object.freeze([...files].reverse());
    expect(fixFingerprint({ ...input, files: reversed })).toBe(fixFingerprint(input));
  });

  it.each([
    ["내용 한 글자", { files: [{ ...files[0], content: "값 = 2\n" }, files[1], files[2]] }],
    ["경로", { files: [{ ...files[0], path: "wrapper/src/app/app.py" }, files[1], files[2]] }],
    ["종류", { files: [files[0], files[1], { ...files[2], kind: "modified" as const }] }],
    ["파일 하나 빠짐", { files: files.slice(1) }], ["기준 커밋", { baseCommit: "b".repeat(40) }], ["문제 해시", { hash: "f".repeat(12) }],
    ["저장소", { repository: { ...repository, name: "other" } }],
  ])("%s 이(가) 다르면 다르다", (_label, change) => {
    expect(fixFingerprint({ ...input, ...change })).not.toBe(fixFingerprint(input));
  });
});
