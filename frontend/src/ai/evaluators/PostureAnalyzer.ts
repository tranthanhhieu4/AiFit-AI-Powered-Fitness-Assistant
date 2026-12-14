import type { LandmarkPoint } from "../landmarks";
import type { IPostureEvaluator, PostureResult } from "./evaluator.types";
import { SquatEvaluator } from "./SquatEvaluator";
import { PlankEvaluator } from "./PlankEvaluator";
import { PushupEvaluator } from "./PushupEvaluator";
import { DEFAULT_THRESHOLDS, type Thresholds } from "../thresholds";

/** Mục 6.2: thêm bài tập mới = thêm 1 class + 1 dòng đăng ký (Open/Closed) */
export class PostureAnalyzer {
  private evaluators: Map<string, IPostureEvaluator>;

  /** Ngưỡng mặc định hoặc ngưỡng đọc từ FeedbackRules (xem thresholds.ts). */
  constructor(t: Thresholds = DEFAULT_THRESHOLDS) {
    this.evaluators = new Map<string, IPostureEvaluator>([
      ["squat", new SquatEvaluator(t.squat)],
      ["plank", new PlankEvaluator(t.plank)],
      ["pushup", new PushupEvaluator(t.pushup)],
    ]);
  }

  evaluate(exerciseId: string, landmarks: LandmarkPoint[]): PostureResult {
    const evaluator = this.evaluators.get(exerciseId);
    if (!evaluator) throw new Error(`No evaluator for exercise: ${exerciseId}`);
    return evaluator.evaluate(landmarks);
  }
}