import { describe, it, expect } from "vitest";
import { applyRules, DEFAULT_THRESHOLDS } from "./thresholds";
import { createRepCounter } from "./RepCounter";
import { WorkoutTracker } from "./workoutTracker";
import { PostureAnalyzer } from "./evaluators/PostureAnalyzer";
import type { LandmarkPoint } from "./landmarks";
import type { PostureResult } from "./evaluators/evaluator.types";

const rule = (code: string, json: object, isEnabled = true) => ({ code, isEnabled, thresholdsJson: JSON.stringify(json) });

function makeLms(points: Record<number, [number, number]>): LandmarkPoint[] {
  const arr: LandmarkPoint[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 1 }));
  for (const [idx, [x, y]] of Object.entries(points)) arr[Number(idx)] = { x, y, z: 0, visibility: 1 };
  return arr;
}

describe("applyRules — đọc ngưỡng từ FeedbackRules (NFR06)", () => {
  it("không có rule nào → giữ nguyên mặc định", () => {
    expect(applyRules("pushup", [])).toEqual(DEFAULT_THRESHOLDS);
  });

  it("ghi đè ngưỡng Push-up từ thresholdsJson", () => {
    const t = applyRules("pushup", [
      rule("pushup_elbow_flare", { maxElbowFlareDeg: 80 }),
      rule("pushup_hip_sag", { minShoulderHipAnkleAngleDeg: 150 }),
      rule("pushup_depth", { maxElbowAngleDegAtBottom: 110 }),
    ]);
    expect(t.pushup.flareMax).toBe(80);
    expect(t.pushup.alignmentMin).toBe(150);
    expect(t.pushup.depthMaxElbow).toBe(110);
    expect(t.squat).toEqual(DEFAULT_THRESHOLDS.squat); // bài khác không đổi
  });

  it("rule bị tắt hoặc vắng mặt → bỏ kiểm tra tương ứng", () => {
    const t = applyRules("pushup", [rule("pushup_elbow_flare", { maxElbowFlareDeg: 80 }, false), rule("pushup_depth", { maxElbowAngleDegAtBottom: 100 })]);
    expect(t.pushup.flareMax).toBe(180);     // tắt
    expect(t.pushup.alignmentMin).toBe(0);   // vắng mặt (API chỉ trả rule đang bật)
    expect(t.pushup.depthMaxElbow).toBe(100);
  });

  it("giá trị không hợp lệ (JSON hỏng, ngoài 0–180) → giữ mặc định", () => {
    const t = applyRules("squat", [{ code: "squat_depth", thresholdsJson: "{oops" }]);
    expect(t.squat.depthMaxKnee).toBe(DEFAULT_THRESHOLDS.squat.depthMaxKnee);
    const t2 = applyRules("squat", [rule("squat_depth", { minKneeAngleDeg: 500 })]);
    expect(t2.squat.depthMaxKnee).toBe(DEFAULT_THRESHOLDS.squat.depthMaxKnee);
  });

  it("Admin nới độ sâu Squat lên 100° → rep ở 95° được tính đúng", () => {
    const t = applyRules("squat", [rule("squat_depth", { minKneeAngleDeg: 100 })]);
    const rc = createRepCounter("squat", t)!;
    let rep = null;
    for (const a of [172, 172, 172, 120, 95, 95, 95, 120, 150, 160, 165, 170, 170, 170]) rep = rc.update(a, []) ?? rep;
    expect(rep?.correct).toBe(true);
    const rcDefault = createRepCounter("squat")!;
    let rep2 = null;
    for (const a of [172, 172, 172, 120, 95, 95, 95, 120, 150, 160, 165, 170, 170, 170]) rep2 = rcDefault.update(a, []) ?? rep2;
    expect(rep2?.correct).toBe(false); // mặc định 90° → nông
  });

  it("PostureAnalyzer dùng ngưỡng mới: dang khuỷu 95.7° bị bắt lỗi khi Admin hạ FLARE_MAX xuống 90°", () => {
    const lms = makeLms({ 11: [0.3, 0.4], 13: [0.5, 0.38], 15: [0.5, 0.2], 23: [0.3, 0.6], 27: [0.3, 0.8] });
    const strict = new PostureAnalyzer(applyRules("pushup", [rule("pushup_elbow_flare", { maxElbowFlareDeg: 90 }), rule("pushup_hip_sag", { minShoulderHipAnkleAngleDeg: 160 }), rule("pushup_depth", { maxElbowAngleDegAtBottom: 100 })]));
    const loose = new PostureAnalyzer(applyRules("pushup", [rule("pushup_elbow_flare", { maxElbowFlareDeg: 100 }), rule("pushup_hip_sag", { minShoulderHipAnkleAngleDeg: 160 }), rule("pushup_depth", { maxElbowAngleDegAtBottom: 100 })]));
    expect(strict.evaluate("pushup", lms).errors.some((e) => e.errorType === "ElbowFlare")).toBe(true);
    expect(loose.evaluate("pushup", lms).errors.some((e) => e.errorType === "ElbowFlare")).toBe(false);
  });
});

describe("Mất người giữa buổi tập — resetCycle / resumeAfterLoss", () => {
  const good: PostureResult = { isCorrect: true, errors: [], primaryAngle: 0 };

  it("rep đang dở khi mất người không được cộng, các rep trước được giữ nguyên", () => {
    const t = new WorkoutTracker("reps", createRepCounter("squat"));
    let now = 0;
    const feed = (angles: number[]) => angles.forEach((x) => { now += 33; t.onFrame(now, good, x); });
    feed([172, 172, 120, 100, 85, 85, 85, 120, 150, 160, 165, 170, 170, 170]); // 1 rep đúng
    feed([172, 140, 120, 100, 85, 85, 85]);                                   // đang ở đáy thì mất người
    t.resumeAfterLoss();
    now += 5000;
    feed([170, 170, 170, 170]);                                               // quay lại ở tư thế đứng
    expect(t.snapshot().totalReps).toBe(1);                                   // không có rep "ảo"
    feed([120, 100, 85, 85, 85, 120, 150, 160, 165, 170, 170, 170]);           // tập tiếp 1 rep
    const s = t.snapshot();
    expect(s.totalReps).toBe(2);
    expect(s.correctReps).toBe(2);
  });

  it("resetCycle giữ nguyên số thứ tự rep", () => {
    const rc = createRepCounter("pushup")!;
    const feed = (angles: number[]) => angles.map((a) => rc.update(a, [])).filter(Boolean);
    expect(feed([170, 170, 170, 120, 90, 90, 90, 150, 160, 165, 168, 168, 168])).toHaveLength(1);
    feed([170, 120, 90, 90, 90]);
    rc.resetCycle();
    expect(feed([168, 168, 168, 168])).toHaveLength(0);
    const next = feed([120, 90, 90, 90, 150, 160, 165, 168, 168, 168]);
    expect(next).toHaveLength(1);
    expect(next[0]!.repIndex).toBe(2);
  });
});
