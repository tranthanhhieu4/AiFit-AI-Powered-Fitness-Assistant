import { describe, it, expect } from "vitest";
import { createRepCounter } from "./RepCounter";
import { WorkoutTracker } from "./workoutTracker";
import type { PostureResult } from "./evaluators/evaluator.types";

const good: PostureResult = { isCorrect: true, errors: [], primaryAngle: 0 };
const bad: PostureResult = {
  isCorrect: false,
  errors: [{ errorType: "HipsSagging", severity: 1, message: "Hông tụt" }],
  primaryAngle: 0,
};
const FRAME_MS = 33;

describe("WorkoutTracker — đếm rep đúng / sai (Squat)", () => {
  it("đếm 1 rep đúng, 1 rep nông, 1 rep có lỗi tư thế", () => {
    const t = new WorkoutTracker("reps", createRepCounter("squat"));
    let now = 0;
    const feed = (angles: number[], a = good) => angles.forEach((x) => { now += FRAME_MS; t.onFrame(now, a, x); });
    feed([172, 172, 120, 100, 85, 85, 85, 120, 150, 160, 165, 170, 170, 170]);
    feed([172, 172, 135, 135, 135, 150, 160, 165, 170, 170, 170]);
    feed([172, 120, 85, 85, 85], { isCorrect: false, errors: [{ errorType: "ExcessiveDepth", severity: 2, message: "Sâu quá" }], primaryAngle: 0 });
    feed([150, 160, 165, 170, 170, 170]);

    const s = t.snapshot();
    expect(s.totalReps).toBe(3);
    expect(s.correctReps).toBe(1);
    expect(s.incorrectReps).toBe(2);
    expect(s.accuracy).toBe(33);
    expect(s.reps[1].errors).toContain("ShallowDepth");
  });
});

describe("WorkoutTracker — đồng hồ đúng / sai (Plank)", () => {
  const run = (t: WorkoutTracker, from: number, ms: number, a: PostureResult) => {
    let now = from;
    const events = [];
    while (now < from + ms) { now += FRAME_MS; events.push(t.onFrame(now, a, 0)); }
    return { now, events };
  };

  it("đúng tư thế → cộng giờ đúng, sai tư thế → cộng giờ sai, mất người không cộng", () => {
    const t = new WorkoutTracker("hold", null);
    let r = run(t, 0, 5000, good);
    r = run(t, r.now, 3000, bad);
    t.markGap();                       // mất người 4 giây
    r = run(t, r.now + 4000, 2000, good);
    const s = t.snapshot();
    expect(s.correctHoldSec).toBeGreaterThanOrEqual(6);
    expect(s.correctHoldSec).toBeLessThanOrEqual(7);
    expect(s.incorrectHoldSec).toBeGreaterThanOrEqual(2);
    expect(s.incorrectHoldSec).toBeLessThanOrEqual(3);
    expect(s.errors).toEqual([{ label: "Hông tụt", count: 1 }]);
  });

  it("báo 'bắt đầu tính giờ đúng' khi tư thế đúng ổn định, không báo khi nhấp nháy", () => {
    const t = new WorkoutTracker("hold", null);
    let now = 0, became = 0;
    for (let i = 0; i < 200; i++) { now += FRAME_MS; if (t.onFrame(now, i % 2 ? good : bad, 0).becameCorrect) became++; }
    expect(became).toBe(0);
    const r = run(t, now, 1500, good);
    expect(r.events.filter((e) => e.becameCorrect)).toHaveLength(1);
  });

  it("khen mốc 10 giây đúng tư thế", () => {
    const t = new WorkoutTracker("hold", null);
    const r = run(t, 0, 10500, good);
    expect(r.events.filter((e) => e.milestoneSec === 10)).toHaveLength(1);
  });
});
