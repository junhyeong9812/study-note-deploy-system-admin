/** 용도 fix 의 답 — 실행 자리가 검증해 돌려준 것을 어드민이 한 번 더 검증한다(순수). 꼴만 본다 — 경로와 내용의 판정은 fix-patch-check.ts.
 * 규칙은 실행 자리의 검증과 같다. 하나라도 틀리면 null 이고, 고쳐 쓰지도 잘라 내지도 않는다. 길이는 코드 포인트로 센다. */

export interface FixEdit {
  path: string;
  oldText: string;
  newText: string;
}

export type FixAnswer =
  | { decision: "no_fix"; reason: string }
  | { decision: "fix"; reason: string; edits: FixEdit[]; newTest: string };

const ANSWER_FIELDS = ["decision", "reason", "edits", "new_test"] as const;
const EDIT_FIELDS = ["path", "old_text", "new_text"] as const;
const REASON_MAXIMUM_LENGTH = 2_000;
const EDITS_MAXIMUM_COUNT = 10;
const PATH_MAXIMUM_LENGTH = 200;
const EDIT_TEXT_MAXIMUM_LENGTH = 8_000;
const NEW_TEST_MAXIMUM_LENGTH = 12_000;
/** 보이는 글자 — analysis-answer.ts 의 isAnswerText 와 같은 뜻(공백 · 제어 · 서식이 아닌 것). */
const VISIBLE_CHARACTER = /[^\p{Z}\p{Cc}\p{Cf}]/u;

/** 칸이 정확히 fields 인 객체인가 — 아니면 null. */
function exactFields<Field extends string>(value: unknown, fields: readonly Field[]): Record<Field, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  if (Object.keys(value).length !== fields.length || !fields.every((field) => Object.hasOwn(value, field))) return null;
  return value as Record<Field, unknown>;
}

/** minimum~maximum 자이고 짝 없는 서로게이트가 없는 글. */
function isText(value: unknown, minimum: number, maximum: number): value is string {
  if (typeof value !== "string" || value.length > maximum * 2 || !value.isWellFormed()) return false;
  const length = Array.from(value).length;
  return length >= minimum && length <= maximum;
}

function isVisibleText(value: unknown, maximum: number): value is string {
  return isText(value, 1, maximum) && VISIBLE_CHARACTER.test(value);
}

function parseEdit(value: unknown): FixEdit | null {
  const edit = exactFields(value, EDIT_FIELDS);
  if (edit === null) return null;
  const { path, old_text: oldText, new_text: newText } = edit;
  if (!isText(path, 1, PATH_MAXIMUM_LENGTH) || !isText(oldText, 1, EDIT_TEXT_MAXIMUM_LENGTH) || !isText(newText, 0, EDIT_TEXT_MAXIMUM_LENGTH)) return null;
  return { path, oldText, newText };
}

export function parseFixAnswer(value: unknown): FixAnswer | null {
  const answer = exactFields(value, ANSWER_FIELDS);
  if (answer === null) return null;
  const { decision, reason, edits: rawEdits, new_test: newTest } = answer;
  if (!isVisibleText(reason, REASON_MAXIMUM_LENGTH) || !Array.isArray(rawEdits)) return null;
  if (decision === "no_fix") return rawEdits.length === 0 && newTest === "" ? { decision, reason } : null;
  if (decision !== "fix" || rawEdits.length < 1 || rawEdits.length > EDITS_MAXIMUM_COUNT || !isVisibleText(newTest, NEW_TEST_MAXIMUM_LENGTH)) return null;
  const edits: FixEdit[] = [];
  for (const rawEdit of rawEdits) {
    const edit = parseEdit(rawEdit);
    if (edit === null) return null;
    edits.push(edit);
  }
  return { decision, reason, edits, newTest };
}
