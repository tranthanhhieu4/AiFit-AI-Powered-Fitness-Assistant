export const LM = {
  NOSE: 0,
  LEFT_SHOULDER: 11, RIGHT_SHOULDER: 12,
  LEFT_ELBOW: 13,    RIGHT_ELBOW: 14,
  LEFT_WRIST: 15,    RIGHT_WRIST: 16,
  LEFT_HIP: 23,      RIGHT_HIP: 24,
  LEFT_KNEE: 25,     RIGHT_KNEE: 26,
  LEFT_ANKLE: 27,    RIGHT_ANKLE: 28,
  LEFT_FOOT: 31,     RIGHT_FOOT: 32,
} as const;

export const SKELETON_EDGES: [number, number][] = [
  [11, 12], [11, 23], [12, 24], [23, 24],
  [11, 13], [13, 15],
  [12, 14], [14, 16],
  [23, 25], [25, 27], [27, 31],
  [24, 26], [26, 28], [28, 32],
];

export interface LandmarkPoint {
  x: number;
  y: number;
  z: number;
  visibility: number;
}

/** Các khớp của một bên cơ thể (trái hoặc phải). */
export interface BodySide {
  SHOULDER: number; ELBOW: number; WRIST: number;
  HIP: number; KNEE: number; ANKLE: number;
}

export const LEFT_SIDE: BodySide = { SHOULDER: 11, ELBOW: 13, WRIST: 15, HIP: 23, KNEE: 25, ANKLE: 27 };
export const RIGHT_SIDE: BodySide = { SHOULDER: 12, ELBOW: 14, WRIST: 16, HIP: 24, KNEE: 26, ANKLE: 28 };

/**
 * Chọn bên cơ thể camera nhìn rõ hơn (tổng visibility của các khớp bài tập cần dùng).
 * Quay nghiêng bên nào về camera cũng chấm đúng; bằng nhau thì dùng bên trái.
 */
export function pickSide(lms: LandmarkPoint[], joints: (keyof BodySide)[]): BodySide {
  const score = (s: BodySide) => joints.reduce((a, j) => a + (lms[s[j]]?.visibility ?? 0), 0);
  return score(RIGHT_SIDE) > score(LEFT_SIDE) ? RIGHT_SIDE : LEFT_SIDE;
}
