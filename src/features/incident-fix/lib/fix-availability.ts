/** 수정 제안을 어디까지 켰는가 · 어떤 문제가 대상인가(순수 — 설정은 부르는 쪽이 준다). 고칠 글을 만드는 것과 올리는 것을 따로 켠다.
 * missing 은 비었거나 쓸 수 없는 설정의 **이름만**이다 — 값도, 키를 읽다 난 예외의 글도 싣지 않는다(키 조각이 섞일 수 있다). */
import { createPrivateKey } from "node:crypto";
import { githubRepositoryFor, type GitHubRepository } from "@/features/deploy-detail/lib/github-repository";
import { fixProfileFor, type FixProfile } from "@/features/incident-fix/lib/fix-profile";
import { incidentActionServiceOf } from "@/features/incidents/lib/incident-actions";
import type { OpenIncident } from "@/features/incidents/lib/incident-list";
import { isHttpBaseUrl } from "@/shared/lib/upstream-fetch";

export type FixAvailability =
  | { propose: false; upload: false; missing: string[] }
  | { propose: true; upload: false; missing: string[] }
  | { propose: true; upload: true; missing: [] };

/** ServerConfig 의 같은 이름 칸. */
export interface FixSettings {
  fixMode: string;
  fixGithubAppId: string;
  fixGithubInstallationId: string;
  fixGithubPrivateKeyBase64: string;
  claudeRunnerUrl: string;
  claudeRunnerCallSecret: string;
  logRedisUrl: string;
}

const APP_ID_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;
const INSTALLATION_ID_PATTERN = /^[1-9][0-9]{0,18}$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const MINIMUM_KEY_BITS = 2_048;

/** PEM 의 base64 로 적은 RSA 키인가. */
function isUsablePrivateKey(value: string): boolean {
  if (!BASE64_PATTERN.test(value)) return false;
  try {
    const key = createPrivateKey({ key: Buffer.from(value, "base64"), format: "pem" });
    return key.asymmetricKeyType === "rsa" && (key.asymmetricKeyDetails?.modulusLength ?? 0) >= MINIMUM_KEY_BITS;
  } catch {
    return false;
  }
}

/** propose 가 꺼졌으면 그것을 막는 이름, 켜졌는데 upload 가 꺼졌으면 올리기에 모자란 이름. FIX_MODE 가 propose 라서 꺼진 것은 빠진 설정이 아니라 싣지 않는다. */
export function fixAvailability(settings: FixSettings): FixAvailability {
  const { fixMode } = settings;
  const missing: string[] = [];
  if (fixMode !== "propose" && fixMode !== "pull_request") missing.push("FIX_MODE");
  if (!isHttpBaseUrl(settings.claudeRunnerUrl)) missing.push("CLAUDE_RUNNER_URL");
  if (settings.claudeRunnerCallSecret.length === 0) missing.push("CLAUDE_RUNNER_SECRET");
  if (settings.logRedisUrl.length === 0) missing.push("LOG_REDIS_URL");
  if (missing.length > 0) return { propose: false, upload: false, missing };

  if (!APP_ID_PATTERN.test(settings.fixGithubAppId)) missing.push("FIX_GITHUB_APP_ID");
  if (!INSTALLATION_ID_PATTERN.test(settings.fixGithubInstallationId)) missing.push("FIX_GITHUB_INSTALLATION_ID");
  if (!isUsablePrivateKey(settings.fixGithubPrivateKeyBase64)) missing.push("FIX_GITHUB_PRIVATE_KEY_BASE64");
  return missing.length === 0 && fixMode === "pull_request" ? { propose: true, upload: true, missing: [] } : { propose: true, upload: false, missing };
}

export type FixTarget =
  | { ok: true; profile: FixProfile; repository: GitHubRepository }
  | { ok: false; reason: "kind_not_supported" | "service_not_supported" };

/** 코드가 원인일 수 있는 종류(오류 로그 · 배포 실패)이고 그 서비스의 프로필이 있는가. */
export function fixTargetOf(incident: OpenIncident): FixTarget {
  if (incident.kind !== "error_logs" && incident.kind !== "deploy_failed") return { ok: false, reason: "kind_not_supported" };
  const service = incidentActionServiceOf(incident, null);   // 두 종류는 서비스를 스스로 안다 — 서버의 서비스를 찾지 않는다
  const profile = service.ok ? fixProfileFor(service.service) : null;
  const repository = profile === null ? null : githubRepositoryFor(profile.service);
  return profile === null || repository === null ? { ok: false, reason: "service_not_supported" } : { ok: true, profile, repository };
}
