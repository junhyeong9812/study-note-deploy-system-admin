/** 감시의 빈틈을 메운 길의 표시를 실제로 렌더해(TrafficMapBody → HTML) 칩의 글자 · 결 · 읽히는 이름 · 범례를 본다 — 명세 watch-gaps 2절 task 04 가운데 화면에 닿는 것.
 * 사건은 서버가 보내는 꼴(JSON)을 브라우저의 해석기(reduceTrafficMapStream)로 다시 읽은 뒤 그린다. 자세히 보기(누른 상태)는 traffic-watch-gaps.test.ts 가 화면 모델로 본다. */
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { initialTrafficMapStreamState, reduceTrafficMapStream } from "@/features/traffic-map/lib/traffic-map-stream-state";
import { eventOf } from "@/features/traffic-map/lib/traffic-server-map-test-fakes";
import type { TrafficMapView } from "@/features/traffic-map/lib/traffic-map-view";
import {
  alertMonitorsData, envelope, productionWatchContainers, productionWatchView,
} from "@/features/traffic-map/lib/traffic-watch-test-fakes";
import { TrafficMapBody } from "@/features/traffic-map/ui/TrafficMapBody";

async function render(view: TrafficMapView): Promise<string> {
  const state = reduceTrafficMapStream(initialTrafficMapStreamState(null), { type: "map", data: JSON.stringify(eventOf(view)) });
  expect(state.brokenEvents, "사건이 브라우저의 해석을 지나야 한다").toBe(0);
  const rendererModuleName = "react-dom/server";
  const renderer = (await import(/* @vite-ignore */ rendererModuleName)) as { renderToStaticMarkup: (node: unknown) => string };
  return renderer.renderToStaticMarkup(createElement(TrafficMapBody, { range: "5m", state }));
}

function decode(value: string): string {
  return value.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}

function textOf(fragment: string): string {
  return decode(fragment.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

function svgOf(html: string): string {
  const match = /<svg[^>]*data-traffic-figure[\s\S]*?<\/svg>/.exec(html);
  expect(match, "통신의 그림이 없다").not.toBeNull();
  return match![0];
}

/** marker 를 가진 요소의 여는 태그부터 짝인 닫는 태그까지. */
function elementFragment(html: string, marker: string): string {
  const at = html.indexOf(marker);
  expect(at, `${marker} 가 없다`).toBeGreaterThan(-1);
  const start = html.lastIndexOf("<", at);
  const tag = /^<([a-z0-9]+)/.exec(html.slice(start))![1];
  let depth = 0;
  for (const match of html.slice(start).matchAll(new RegExp(`<${tag}[\\s>]|</${tag}>`, "g"))) {
    depth += match[0] === `</${tag}>` ? -1 : 1;
    if (depth === 0) return html.slice(start, start + match.index + match[0].length);
  }
  throw new Error(`${marker} 의 닫는 태그가 없다`);
}

function chipLabel(svg: string, key: string): string {
  const marker = `data-watch-key="chip:${key}"`;
  const at = svg.indexOf(marker);
  expect(at, `${key} 칩`).toBeGreaterThan(-1);
  const tag = svg.slice(svg.lastIndexOf("<", at), svg.indexOf(">", at) + 1);
  return decode(/aria-label="([^"]*)"/.exec(tag)![1]);
}

/** 칩 하나의 감시의 칸들 — 갈래 → [글자, 결]. 자원뿐이면 gap 에 그 글. */
function marksOf(svg: string, key: string): { facets: Record<string, [string, string]>; gap: string | null; onlyResource: boolean } {
  const chip = elementFragment(svg, `data-watch-key="chip:${key}"`);
  const facets = Object.fromEntries([...chip.matchAll(/<g data-watch-facet="([a-z]+)" data-watch-tone="([a-z]+)">([\s\S]*?)<\/g>/g)]
    .map((match) => [match[1], [textOf(match[3]), match[2]] as [string, string]]));
  const gap = /<g data-watch-gap="">([\s\S]*?)<\/g>/.exec(chip);
  return { facets, gap: gap === null ? null : textOf(gap[1]), onlyResource: /^<g [^>]*data-watch-only-resource="true"/.test(chip) };
}

function legendOf(html: string): string {
  const at = html.indexOf("칩 오른쪽의 네 칸");
  expect(at, "범례가 없다").toBeGreaterThan(-1);
  return textOf(html.slice(html.lastIndexOf("<p", at), html.indexOf("</p>", at)));
}

const alertProxy = (status: string) => ({ name: "alert-proxy", status, down_since: status === "DOWN" ? "2026-11-25T04:00:00Z" : "", reason: status === "DOWN" ? "unreachable" : "" });

describe("범례의 새 글자는 칩의 글자와 맞는다", () => {
  it("범례의 새 글자는 칩의 글자와 맞는다 - 구(구성 요소로 직접) · 엣(엣지 감시자) · 드(드물게 보냄)가 범례에 있고 칩에 같은 글자로 그려진다", async () => {
    const html = await render(await productionWatchView());
    const svg = svgOf(html);
    const legend = legendOf(html);
    const componentGlyph = marksOf(svg, "ci-agent-158/backend-es").facets.health[0];
    const edgeGlyph = marksOf(svg, "ci-agent-9/alert-app-green").facets.health[0];
    const rareGlyph = marksOf(svg, "ci-agent-158/backend-redis-aof-rewrite").facets.log[0];
    expect([componentGlyph, edgeGlyph, rareGlyph]).toEqual(["구", "엣", "드"]);
    expect(legend).toContain(`직 / ${componentGlyph} / 간 헬스 감시 직접 / 구성 요소로 직접 / 간접(정상)`);
    expect(legend).toContain(`${edgeGlyph} 엣지 감시자만 봄(상태 모름)`);
    expect(legend).toContain(`${rareGlyph} 드물게 보냄(최근에 없음 — 보내는 길이 끊긴 것과 가르지 못함`);
    // 드의 범례는 조용함을 정상이라 단정하지 않는다
    const rareLegend = legend.slice(legend.indexOf(`${rareGlyph} 드물게 보냄`), legend.indexOf(" · ✕"));
    expect(rareLegend).not.toContain("정상");
    // 새 글자 셋은 범례의 다른 글자와 겹치지 않는다(각각 범례에 한 번)
    for (const glyph of [componentGlyph, edgeGlyph, rareGlyph]) expect(legend.split(" ").filter((word) => word === glyph), glyph).toHaveLength(1);
  });
});

describe("렌더: alert-nginx · alert-app · 구성 요소 · 자원뿐", () => {
  it("렌더: alert-nginx 의 헬스 칸은 목록에 alert-proxy 가 있을 때만 직접 감시(대조: 없으면 대상 아님의 –)", async () => {
    const listed = svgOf(await render(await productionWatchView({ monitors: () => envelope(alertMonitorsData({ extra: [alertProxy("UP")] })) })));
    expect(marksOf(listed, "ci-agent-9/alert-nginx").facets.health).toEqual(["직", "ok"]);
    const down = svgOf(await render(await productionWatchView({ monitors: () => envelope(alertMonitorsData({ extra: [alertProxy("DOWN")] })) })));
    expect(marksOf(down, "ci-agent-9/alert-nginx").facets.health).toEqual(["✕", "problem"]);
    expect(chipLabel(down, "ci-agent-9/alert-nginx")).toContain("헬스 감시 직접 · 장애");
    const absent = svgOf(await render(await productionWatchView()));
    expect(marksOf(absent, "ci-agent-9/alert-nginx").facets.health).toEqual(["–", "neutral"]);
    expect(chipLabel(absent, "ci-agent-9/alert-nginx")).toContain("헬스 감시 없음");
  });

  it("렌더: alert-app 의 활성 자리는 엣 · 중립 · 읽히는 이름에 상태 낱말이 없다 · 쉬는 자리는 다른 쉬는 자리와 같은 칸", async () => {
    const svg = svgOf(await render(await productionWatchView({ monitors: () => envelope(alertMonitorsData({ down: { admin: "status 503" } })) })));
    expect(marksOf(svg, "ci-agent-9/alert-app-green").facets.health).toEqual(["엣", "neutral"]);
    expect(chipLabel(svg, "ci-agent-9/alert-app-green")).not.toMatch(/정상|장애/);
    expect(marksOf(svg, "ci-agent-9/alert-app-green").onlyResource).toBe(false);
    expect(marksOf(svg, "ci-agent-9/alert-app-blue").facets.health).toEqual(marksOf(svg, "ci-agent-9/front-app-green").facets.health);
  });

  it("렌더: backend-deps 의 까닭에 실린 구성 요소만 장애의 칸 · 나머지 구성 요소는 구", async () => {
    const svg = svgOf(await render(await productionWatchView({ monitors: () => envelope(alertMonitorsData({ down: { "backend-deps": "정상이 아닌 구성 요소: redis" } })) })));
    expect(marksOf(svg, "ci-agent-158/backend-redis").facets.health).toEqual(["✕", "problem"]);
    expect(marksOf(svg, "ci-agent-158/backend-postgres").facets.health).toEqual(["구", "ok"]);
    expect(marksOf(svg, "ci-agent-158/backend-es").facets.health).toEqual(["구", "ok"]);
    expect(marksOf(svg, "ci-agent-158/backend-app-blue").facets.health).toEqual(["✕", "problem"]);
    // 꼴이 어긋난 까닭이면 넷 모두 장애
    const unparsed = svgOf(await render(await productionWatchView({ monitors: () => envelope(alertMonitorsData({ down: { "backend-deps": "정상이 아닌 구성 요소: redis,postgres" } })) })));
    for (const name of ["backend-redis", "backend-postgres", "backend-es", "backend-embedding"]) expect(marksOf(unparsed, `ci-agent-158/${name}`).facets.health, name).toEqual(["✕", "problem"]);
  });

  it("렌더: 어느 표에도 없는 컨테이너의 칩은 자원뿐 · 읽히는 이름에 감시 빈틈(대조: 운영의 31 에는 자원뿐이 없다)", async () => {
    const containers = productionWatchContainers({ extra: { "ci-agent-158": [{ name: "backend-sidecar-probe", project: "study-note-deploy-system-backend", state: "running" }] } });
    const svg = svgOf(await render(await productionWatchView({}, containers)));
    const marks = marksOf(svg, "ci-agent-158/backend-sidecar-probe");
    expect(marks.onlyResource).toBe(true);
    expect(marks.gap).toBe("자원뿐");
    expect(chipLabel(svg, "ci-agent-158/backend-sidecar-probe")).toContain("감시 빈틈(자원 지표뿐)");
    expect(svg.match(/>자원뿐</g) ?? []).toHaveLength(1);
  });
});
