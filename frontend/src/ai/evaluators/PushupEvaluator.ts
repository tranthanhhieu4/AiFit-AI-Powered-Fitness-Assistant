import { pickSide, type LandmarkPoint } from "../landmarks";
import { hipOffset } from "./PlankEvaluator";
import { calculateAngle } from "../geometry/angleCalculator";
import type { IPostureEvaluator, PostureError, PostureResult } from "./evaluator.types";
import { DEFAULT_THRESHOLDS, type Thresholds } from "../thresholds";

/** Nới điều kiện đúng (12/2026): Flare > 95° → lỗi. Bodyline < 160° → SaggingBack. ROM ở RepCounter (khuỷu ≤ 100°).
 *  Ngưỡng thật lấy từ FeedbackRules qua thresholds.ts. */
export class PushupEvaluator implements IPostureEvaluator {
  /** Ngưỡng lấy từ FeedbackRules (mặc định ALIGNMENT_MIN = 160°, FLARE_MAX = 95°). */
  constructor(private readonly t: Thresholds["pushup"] = DEFAULT_THRESHOLDS.pushup) {}

  evaluate(lms: LandmarkPoint[]): PostureResult {
    const errors: PostureError[] = [];

    // Dùng bên người camera nhìn rõ hơn (người tập có thể quay trái hoặc phải)
    const s = pickSide(lms, ["SHOULDER", "ELBOW", "WRIST", "HIP", "ANKLE"]);
    const sh = lms[s.SHOULDER], hip = lms[s.HIP], ank = lms[s.ANKLE];
    const elbowAngle = calculateAngle(sh, lms[s.ELBOW], lms[s.WRIST]);
    const bodyline = calculateAngle(sh, hip, ank);
    const flare = calculateAngle(hip, sh, lms[s.ELBOW]);

    if (bodyline < this.t.alignmentMin) {
      // Phân biệt hướng lệch: hông thấp hơn đường vai–cổ chân = võng lưng, cao hơn = nhô hông
      const dev = hipOffset(sh, hip, ank);
      if (dev < -this.t.deviation) {
        errors.push({ errorType: "HipsPiking", severity: 1, message: "Hông đang nhô cao quá — hạ hông xuống để người thẳng như một đường kẻ nhé" });
      } else {
        // ★ GIỮ NGUYÊN errorType "SaggingBack" (mã lưu DB qua ruleCode)
        errors.push({ errorType: "SaggingBack", severity: 1, message: "Bạn đang võng lưng rồi — hãy siết bụng và giữ người thẳng như một đường kẻ nhé" });
      }
    }
    if (flare > this.t.flareMax) {
      // ★ ĐỔI CHỮ — chỉ đổi message, GIỮ NGUYÊN errorType "ElbowFlare"
      errors.push({ errorType: "ElbowFlare", severity: 2, message: "Khuỷu tay đang dang quá rộng — hãy áp sát vào thân người nhé" });
    }

    return { isCorrect: errors.length === 0, errors, primaryAngle: elbowAngle, secondaryAngle: bodyline };
  }
}