// Ngưỡng góc dùng bởi bộ chấm tư thế và bộ đếm rep.
// Giá trị mặc định = giá trị đã hiệu chỉnh; khi có mạng, trang Live Workout đọc FeedbackRules của bài tập
// từ API (GET /api/exercises/{code}) và ghi đè bằng applyRules() — Admin đổi ngưỡng là có hiệu lực (NFR06).

export interface Thresholds {
  squat: {
    enterBottom: number;      // góc gối < giá trị → vào đáy
    exitBottom: number;       // góc gối > giá trị → lên lại, +1 rep
    depthMaxKnee: number;     // góc gối nhỏ nhất của rep phải ≤ giá trị, nếu không: ShallowDepth
    excessiveFlexion: number; // độ gập gối (180 − góc) > giá trị → ExcessiveDepth
  };
  plank: {
    alignmentMin: number;     // góc vai–hông–cổ chân < giá trị → lỗi thẳng hàng
    deviation: number;        // độ lệch hông để phân biệt tụt / nâng hông
  };
  pushup: {
    enterBottom: number;
    exitBottom: number;
    depthMaxElbow: number;    // góc khuỷu nhỏ nhất của rep phải ≤ giá trị, nếu không: InsufficientROM
    alignmentMin: number;     // góc vai–hông–cổ chân < giá trị → SaggingBack / HipsPiking
    deviation: number;        // độ lệch hông để phân biệt võng lưng / nhô hông
    flareMax: number;         // góc dang khuỷu > giá trị → ElbowFlare
  };
  stableFrames: number;
}

export const DEFAULT_THRESHOLDS: Thresholds = {
  squat: { enterBottom: 140, exitBottom: 155, depthMaxKnee: 90, excessiveFlexion: 135 },
  plank: { alignmentMin: 165, deviation: 0.04 },
  pushup: { enterBottom: 145, exitBottom: 155, depthMaxElbow: 100, alignmentMin: 160, deviation: 0.04, flareMax: 95 },
  stableFrames: 3,
};

/** Rule có trong API (chỉ cần mã, trạng thái và JSON ngưỡng). */
export interface RuleThreshold {
  code: string;
  isEnabled?: boolean;
  thresholdsJson: string;
}

/** Mã rule → [bài, tham số, khóa trong JSON, giá trị khi rule bị tắt (= bỏ kiểm tra)]. */
const RULE_MAP: Record<string, [keyof Omit<Thresholds, 'stableFrames'>, string, string, number]> = {
  squat_depth: ['squat', 'depthMaxKnee', 'minKneeAngleDeg', 180],
  plank_hip_sag: ['plank', 'alignmentMin', 'maxShoulderHipAnkleAngleDeg', 0],
  pushup_depth: ['pushup', 'depthMaxElbow', 'maxElbowAngleDegAtBottom', 180],
  pushup_hip_sag: ['pushup', 'alignmentMin', 'minShoulderHipAnkleAngleDeg', 0],
  pushup_elbow_flare: ['pushup', 'flareMax', 'maxElbowFlareDeg', 180],
};

const clone = (t: Thresholds): Thresholds => JSON.parse(JSON.stringify(t));

/**
 * Ghi đè ngưỡng mặc định bằng rule của một bài tập.
 * - Rule có giá trị số hợp lệ (0–180) → dùng giá trị đó.
 * - Rule bị tắt (isEnabled = false) hoặc vắng mặt khi API trả về rule của bài đó → bỏ kiểm tra tương ứng.
 * - API không trả rule nào cho bài → giữ nguyên mặc định (dữ liệu chưa seed hoặc lỗi).
 */
export function applyRules(exerciseCode: string, rules: RuleThreshold[], base: Thresholds = DEFAULT_THRESHOLDS): Thresholds {
  const t = clone(base);
  if (!rules.length) return t;
  const byCode = new Map(rules.map(r => [r.code, r]));
  for (const [ruleCode, [ex, param, key, offValue]] of Object.entries(RULE_MAP)) {
    if (ex !== exerciseCode) continue;
    const target = t[ex] as Record<string, number>;
    const rule = byCode.get(ruleCode);
    if (!rule || rule.isEnabled === false) { target[param] = offValue; continue; }
    let value: unknown;
    try { value = (JSON.parse(rule.thresholdsJson || '{}') as Record<string, unknown>)[key]; } catch { value = undefined; }
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 180) target[param] = value;
  }
  return t;
}
