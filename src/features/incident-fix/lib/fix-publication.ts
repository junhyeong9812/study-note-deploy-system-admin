/** 공개 저장소에 올라가는 글과 그 지문(순수). 제목 · 본문은 고정 틀이고, 넣을 수 있는 것은 문제 해시 · 기준 커밋 · 파일의 수뿐이다
 * — 모델이 쓴 까닭과 분석의 글은 입력의 형에 자리가 없다. */
import { createHash, createHmac } from "node:crypto";
import type { GitHubRepository } from "@/features/deploy-detail/lib/github-repository";
import type { FixedFile } from "@/features/incident-fix/lib/fix-patch-check";

const INCIDENT_HASH_LENGTH = 12;
const BRANCH_FINGERPRINT_LENGTH = 8;

/** 공개되는 문제 이름. 문제 식별자는 짐작하기 쉬워 키 없이 해시하면 되짚을 수 있다. 빈 키는 예외. */
export function incidentHash(signingKey: string, incidentId: string): string {
  if (signingKey.trim().length === 0) throw new Error("incident hash key is empty");
  return createHmac("sha256", signingKey).update(`incident-fix-hash\nv1\n${incidentId}`).digest("hex").slice(0, INCIDENT_HASH_LENGTH);
}

export interface FixPublicationInput {
  /** incidentHash 의 답 */
  hash: string;
  baseCommit: string;
  /** checkFixPatch 의 files — 고친 앱 파일과 새 테스트 */
  files: readonly FixedFile[];
}

export interface FixPublication {
  /** PR 의 제목이자 커밋 메시지 */
  title: string;
  body: string;
  branch: string;
}

function publicText({ hash, baseCommit, files }: FixPublicationInput): Pick<FixPublication, "title" | "body"> {
  return {
    title: `fix: 문제 ${hash} 의 수정 제안`,
    body: [
      "어드민의 문제 화면에서 요청한 수정 제안이다. 자동으로 만들었고, 병합 전에 사람이 diff 를 읽는다.",
      "",
      `- 문제: ${hash}`,
      `- 기준 커밋: ${baseCommit}`,
      `- 바뀐 파일: ${files.filter(({ kind }) => kind === "modified").length}개, 새 테스트 1개`,
      "",
      "원인과 근거는 공개하지 않는다. 어드민의 문제 화면에서 본다.",
    ].join("\n"),
  };
}

/** 사람이 본 것 = 올리는 것을 잇는 값(16진 64자). 글마다 바이트 수를 앞에 붙여 글의 경계가 섞이지 않는다.
 * 제목과 본문은 여기서 같은 틀로 만든다 — fixPublication 이 내는 것과 갈라질 수 없다. 브랜치 이름은 지문에서 나오므로 넣지 않는다. */
export function fixFingerprint(input: FixPublicationInput & { repository: GitHubRepository }): string {
  const { repository, baseCommit, files } = input;
  const { title, body } = publicText(input);
  const filesByPath = [...files].sort((left, right) => (left.path < right.path ? -1 : 1));
  const texts = [
    "incident-fix", "v1", `${repository.owner}/${repository.name}`, baseCommit, title, body, String(files.length),
    ...filesByPath.flatMap(({ kind, path, content }) => [kind, path, content]),
  ];
  const digest = createHash("sha256");
  for (const text of texts) digest.update(`${Buffer.byteLength(text, "utf8")}:${text}\n`, "utf8");
  return digest.digest("hex");
}

export function fixPublication(input: FixPublicationInput & { fingerprint: string }): FixPublication {
  return { ...publicText(input), branch: `fix/incident-${input.hash}-${input.fingerprint.slice(0, BRANCH_FINGERPRINT_LENGTH)}` };
}
