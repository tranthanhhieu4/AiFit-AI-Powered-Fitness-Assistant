// src/ai/cameraValidation.ts
// Kiểm tra camera trước buổi tập — mỗi điều kiện có 2 câu đồng bộ với nhau:
//   label : chữ hiện trên checklist ở màn hình (dấu ✓/✗ đứng trước)
//   hint  : câu giọng đọc huấn luyện viên khi điều kiện đó CHƯA đạt  ★ NEW
// (WorkoutPage sẽ đọc fail.hint qua loa — xem ★ VOICE 8 bên đó)
// Hint viết bằng chữ thuần, KHÔNG dùng ký hiệu (~ – →) để giọng đọc tự nhiên.
import type { NormalizedLandmark } from "@mediapipe/tasks-vision";

export interface ValidationCheck {
  id: string;
  label: string;
  hint: string; // ★ NEW — câu đọc ra loa khi check này chưa đạt
  ok: boolean;
}

export interface ValidationReport {
  allOk: boolean;
  checks: ValidationCheck[];
}

// 8 khớp chính cần thấy rõ: 2 vai (11,12) – 2 hông (23,24) – 2 gối (25,26) – 2 cổ chân (27,28)
const BODY_JOINTS = [11, 12, 23, 24, 25, 26, 27, 28];

export function validateCameraFrame(lms: NormalizedLandmark[] | null): ValidationReport {
  const present = !!lms && lms.length === 33;

  // 1) Có người trong khung hình không?
  const personOk = present;

  // 2) Cơ thể thấy rõ đủ chưa? — 8 khớp chính visibility ≥ 0.5, cho phép tối đa 2 khớp mờ
  let lowJoints = 0;
  if (present) {
    for (const i of BODY_JOINTS) if ((lms![i].visibility ?? 0) < 0.5) lowJoints++;
  }
  const bodyOk = present && lowJoints <= 2;

  // 3) Khoảng cách hợp lý? — chiều rộng vai chiếm 0.06–0.45 khung hình (≈ đứng cách camera 2–2.5m)
  let shoulderW = 0;
  if (present) {
    const ls = lms![11], rs = lms![12];
    shoulderW = Math.hypot(ls.x - rs.x, ls.y - rs.y);
  }
  const distanceOk = present && shoulderW >= 0.06 && shoulderW <= 0.45;

  // ★ NEW — hint khoảng cách nói theo ĐÚNG hướng lỗi: quá xa → tiến lại, quá gần → lùi ra
  let distanceHint = "";
  if (present && !distanceOk) {
    distanceHint = shoulderW < 0.06
      ? "Bạn đang đứng hơi xa camera — tiến lại gần thêm một chút nhé"
      : "Bạn đang đứng hơi gần camera — lùi ra xa thêm một chút nhé";
  }

  // 4) Toàn thân trong khung? — đầu không bị cắt ở mép trên, chân không bị cắt ở mép dưới
  let headY = 0, feetY = 1;
  if (present) {
    headY = Math.min(lms![0].y, lms![7].y, lms![8].y); // mũi + 2 tai = điểm cao nhất của đầu
    feetY = Math.max(lms![27].y, lms![28].y, lms![29].y, lms![30].y, lms![31].y, lms![32].y); // cổ chân + gót + mũi chân
  }
  const framingOk = present && headY > 0.02 && feetY < 0.98;

  const checks: ValidationCheck[] = [
    {
      id: "person",
      label: "Camera thấy được bạn", // ★ ĐỔI CHỮ
      hint: "Mình chưa thấy bạn — đứng vào trước camera để mình thấy được toàn thân của bạn từ đầu tới chân nhé", // ★ NEW
      ok: personOk,
    },
    {
      id: "body",
      label: "Thấy rõ cơ thể (vai – hông – gối – chân)", // ★ ĐỔI CHỮ
      hint: "Mình thấy bạn rồi nhưng chưa thấy rõ đủ cơ thể — hãy ra nơi sáng hơn hoặc chỉnh camera thẳng vào người bạn nhé", // ★ NEW
      ok: bodyOk,
    },
    {
      id: "distance",
      label: "Đứng cách camera khoảng 2–2.5m", // ★ ĐỔI CHỮ
      hint: distanceHint, // ★ NEW — đọc theo đúng hướng lỗi (quá xa / quá gần)
      ok: distanceOk,
    },
    {
      id: "framing",
      label: "Toàn thân trong khung (từ đầu tới chân)", // ★ ĐỔI CHỮ
      hint: "Lùi ra xa một chút nhé — để camera thấy được toàn thân của bạn từ đầu tới chân", // ★ NEW
      ok: framingOk,
    },
  ];

  return { allOk: checks.every((c) => c.ok), checks };
}