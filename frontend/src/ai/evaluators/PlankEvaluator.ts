import { pickSide, type LandmarkPoint } from "../landmarks";
import { calculateAngle } from "../geometry/angleCalculator";
import type { IPostureEvaluator, PostureError, PostureResult } from "./evaluator.types";
import { DEFAULT_THRESHOLDS, type Thresholds } from "../thresholds";

/**
 * v4.1 Mục 4.2: Bodyline Sh→Hip→Ankle 165–180° = Correct.
 * Sagging/Piking phân biệt bằng lệch hip khỏi đường nối shoulder–ankle:
 * > +0.04 Sagging · < −0.04 Piking.
 */
/** Độ lệch dọc của hông so với đường nối vai–cổ chân (+ = hông thấp hơn đường, − = cao hơn). */
export function hipOffset(sh: LandmarkPoint, hip: LandmarkPoint, ank: LandmarkPoint): number {
  const spanX = ank.x - sh.x;
  const ratio = spanX === 0 ? 0 : (hip.x - sh.x) / spanX;
  return hip.y - (sh.y + ratio * (ank.y - sh.y));
}

export class PlankEvaluator implements IPostureEvaluator {
  /** Ngưỡng lấy từ FeedbackRules (mặc định ALIGNMENT_MIN = 165°, độ lệch hông 0.04). */
  constructor(private readonly t: Thresholds["plank"] = DEFAULT_THRESHOLDS.plank) {}

  evaluate(lms: LandmarkPoint[]): PostureResult {
    const errors: PostureError[] = [];

    // Dùng bên người camera nhìn rõ hơn (người tập có thể quay trái hoặc phải)
    const s = pickSide(lms, ["SHOULDER", "HIP", "ANKLE"]);
    const sh = lms[s.SHOULDER], hip = lms[s.HIP], ank = lms[s.ANKLE];
    const bodyline = calculateAngle(sh, hip, ank);
    const hipDeviation = hipOffset(sh, hip, ank);

    if (bodyline < this.t.alignmentMin) {
      if (hipDeviation > this.t.deviation) {
        // ★ ĐỔI CHỮ — chỉ đổi message, GIỮ NGUYÊN errorType "HipsSagging" (mã lưu DB qua ruleCode)
        errors.push({ errorType: "HipsSagging", severity: 1, message: "Hông đang tụt xuống rồi — hãy nâng hông lên để người thẳng hàng nhé" });
      } else if (hipDeviation < -this.t.deviation) {
        // ★ ĐỔI CHỮ — chỉ đổi message, GIỮ NGUYÊN errorType "HipsPiking"
        errors.push({ errorType: "HipsPiking", severity: 1, message: "Hông đang nâng quá cao — hãy hạ hông xuống một chút nhé" });
      } else {
        // ★ ĐỔI CHỮ — chỉ đổi message, GIỮ NGUYÊN errorType "AlignmentError"
        errors.push({ errorType: "AlignmentError", severity: 1, message: "Hãy giữ người thẳng hàng từ vai đến chân nhé" });
      }
    }

    return { isCorrect: errors.length === 0, errors, primaryAngle: bodyline, secondaryAngle: hipDeviation };
  }
}