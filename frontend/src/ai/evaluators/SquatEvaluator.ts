import { pickSide, type LandmarkPoint } from "../landmarks";
import { calculateAngle, signedAngleBetween } from "../geometry/angleCalculator";
import type { IPostureEvaluator, PostureError, PostureResult } from "./evaluator.types";
import { DEFAULT_THRESHOLDS, type Thresholds } from "../thresholds";

/**
 * v4.1 Mục 4.1: θ = Hip→Knee→Ankle (đứng ≈180°), flexion = 180 − θ.
 * Đủ depth khi flexion ≥ 90° (θ ≤ 90°). flexion > 135° → ExcessiveDepth.
 * ShallowDepth đánh giá ở REP-LEVEL trong RepCounter (counted vs correct).
 */
export class SquatEvaluator implements IPostureEvaluator {
  /** Ngưỡng lấy từ FeedbackRules (mặc định EXCESSIVE_FLEXION = 135°). */
  constructor(private readonly t: Thresholds["squat"] = DEFAULT_THRESHOLDS.squat) {}

  evaluate(lms: LandmarkPoint[]): PostureResult {
    const errors: PostureError[] = [];

    // Dùng bên người camera nhìn rõ hơn (người tập có thể quay trái hoặc phải)
    const s = pickSide(lms, ["SHOULDER", "HIP", "KNEE", "ANKLE"]);
    const kneeJoint = calculateAngle(lms[s.HIP], lms[s.KNEE], lms[s.ANKLE]);
    const flexion = 180 - kneeJoint;

    if (flexion > this.t.excessiveFlexion) {
      // ★ ĐỔI CHỮ — chỉ đổi message (chữ màn hình + câu loa đọc).
      // GIỮ NGUYÊN errorType "ExcessiveDepth" vì mã này được lưu DB qua ruleCode và dùng gộp nhóm lỗi.
      errors.push({ errorType: "ExcessiveDepth", severity: 2, message: "Bạn ngồi xuống hơi sâu quá — lên nhẹ hơn một chút để bảo vệ đầu gối nhé" });
    }

    const trunk = { x: lms[s.HIP].x - lms[s.SHOULDER].x, y: lms[s.HIP].y - lms[s.SHOULDER].y };
    const tibia = { x: lms[s.ANKLE].x - lms[s.KNEE].x, y: lms[s.ANKLE].y - lms[s.KNEE].y };

    return { isCorrect: errors.length === 0, errors, primaryAngle: kneeJoint, secondaryAngle: signedAngleBetween(trunk, tibia) };
  }
}