/**
 * Kịch bản CO-02 (Architecture 2.4.2.4): đo khả năng phát hiện lỗi tư thế trên bộ dữ liệu có nhãn.
 * Mỗi lớp (đúng / võng hông / nhô hông / dang khuỷu / ngồi quá sâu) sinh 200 tư thế nhìn nghiêng,
 * cộng nhiễu ngẫu nhiên σ = 0.005 khung hình (mức rung thường gặp của MediaPipe).
 * Yêu cầu: recall ≥ 85% cho mỗi lỗi, báo nhầm ≤ 10% trên tư thế đúng.
 * Bộ sinh dùng seed cố định → kết quả lặp lại được.
 */
import { describe, it, expect } from "vitest";
import { PostureAnalyzer } from "./PostureAnalyzer";
import type { LandmarkPoint } from "../landmarks";

const N = 200;
const NOISE = 0.005;

function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
const rand = rng(20261220);
const uniform = (a: number, b: number) => a + (b - a) * rand();
const gauss = () => { const u = Math.max(rand(), 1e-9), v = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };

function pose(points: Record<number, [number, number]>): LandmarkPoint[] {
  const arr: LandmarkPoint[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0.1 }));
  for (const [i, [x, y]] of Object.entries(points)) {
    arr[Number(i)] = { x: x + gauss() * NOISE, y: y + gauss() * NOISE, z: 0, visibility: 0.95 };
  }
  return arr;
}

/** Thân nằm ngang nhìn nghiêng: vai → cổ chân, hông lệch khỏi đường thẳng một đoạn `hipDy` (+ = thấp hơn). */
function horizontal(hipDy: number, elbow: [number, number]): LandmarkPoint[] {
  const sh: [number, number] = [0.25, 0.5], ank: [number, number] = [0.85, 0.56];
  const hipX = 0.55, lineY = sh[1] + ((hipX - sh[0]) / (ank[0] - sh[0])) * (ank[1] - sh[1]);
  return pose({ 11: sh, 23: [hipX, lineY + hipDy], 27: ank, 13: [sh[0] + elbow[0], sh[1] + elbow[1]], 15: [sh[0] + elbow[0], sh[1] + elbow[1] + 0.15] });
}

/** Squat nhìn nghiêng với góc gối cho trước (độ). */
function squat(kneeDeg: number): LandmarkPoint[] {
  const knee: [number, number] = [0.5, 0.65], ank: [number, number] = [0.5, 0.85];
  const a = (Math.PI * (180 - kneeDeg)) / 180; // đùi xoay ra sau so với cẳng chân thẳng đứng
  const hip: [number, number] = [knee[0] - 0.2 * Math.sin(a), knee[1] - 0.2 * Math.cos(a)];
  return pose({ 11: [hip[0] + 0.05, hip[1] - 0.25], 23: hip, 25: knee, 27: ank });
}

const analyzer = new PostureAnalyzer();
const TUCKED: [number, number] = [0.06, 0.15];   // khuỷu khép về phía hông
const FLARED: [number, number] = [-0.12, 0.06];  // khuỷu dang về phía đầu

type Case = { exercise: string; make: () => LandmarkPoint[]; expect: string | null };
const CLASSES: Record<string, Case> = {
  "plank đúng":        { exercise: "plank",  make: () => horizontal(uniform(-0.012, 0.012), TUCKED), expect: null },
  "plank võng hông":   { exercise: "plank",  make: () => horizontal(uniform(0.06, 0.12), TUCKED), expect: "HipsSagging" },
  "plank nhô hông":    { exercise: "plank",  make: () => horizontal(uniform(-0.12, -0.06), TUCKED), expect: "HipsPiking" },
  "push-up đúng":      { exercise: "pushup", make: () => horizontal(uniform(-0.012, 0.012), TUCKED), expect: null },
  "push-up võng lưng": { exercise: "pushup", make: () => horizontal(uniform(0.06, 0.12), TUCKED), expect: "SaggingBack" },
  "push-up nhô hông":  { exercise: "pushup", make: () => horizontal(uniform(-0.12, -0.06), TUCKED), expect: "HipsPiking" },
  "push-up dang khuỷu":{ exercise: "pushup", make: () => horizontal(uniform(-0.012, 0.012), FLARED), expect: "ElbowFlare" },
  "squat đúng":        { exercise: "squat",  make: () => squat(uniform(70, 178)), expect: null },
  "squat ngồi quá sâu":{ exercise: "squat",  make: () => squat(uniform(20, 38)), expect: "ExcessiveDepth" },
};

function rate(c: Case): number {
  let hit = 0;
  for (let i = 0; i < N; i++) {
    const r = analyzer.evaluate(c.exercise, c.make());
    const ok = c.expect === null ? r.errors.length > 0 : r.errors.some((e) => e.errorType === c.expect);
    if (ok) hit++;
  }
  return hit / N;
}

describe("CO-02 — phát hiện lỗi tư thế trên dữ liệu có nhãn", () => {
  for (const [name, c] of Object.entries(CLASSES)) {
    if (c.expect === null) {
      it(`${name}: báo nhầm ≤ 10%`, () => {
        const fa = rate(c);
        console.log(`${name.padEnd(20)} báo nhầm = ${(fa * 100).toFixed(1)}%`);
        expect(fa).toBeLessThanOrEqual(0.10);
      });
    } else {
      it(`${name}: recall ≥ 85%`, () => {
        const recall = rate(c);
        console.log(`${name.padEnd(20)} recall = ${(recall * 100).toFixed(1)}%`);
        expect(recall).toBeGreaterThanOrEqual(0.85);
      });
    }
  }
});
