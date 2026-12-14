import type { PostureError, PostureResult } from "./evaluators/evaluator.types";
import type { RepCounter, RepResult } from "./RepCounter";

/**
 * WorkoutTracker — gom toàn bộ thống kê của 1 buổi tập (tách khỏi React để test được).
 *
 *  - Bài đếm rep (Squat, Push-up): mỗi frame đưa góc chuyển động vào RepCounter;
 *    hết 1 chu kỳ → +1 rep, phân loại đúng / sai theo lỗi trong rep đó.
 *  - Bài giữ tư thế (Plank): đồng hồ ĐÚNG chạy khi frame hiện tại đúng tư thế,
 *    đồng hồ SAI chạy khi frame hiện tại sai tư thế. Mất người / tạm dừng → không đếm.
 */

/** Khoảng hở lớn hơn mức này giữa 2 frame (mất người, tab bị ẩn) không cộng vào đồng hồ. */
export const MAX_FRAME_GAP_MS = 500;
/** Tư thế phải đúng liên tục chừng này mới báo "bắt đầu tính giờ đúng". */
export const CORRECT_STABLE_MS = 1000;
/** Tư thế phải sai liên tục chừng này mới coi là đã rời tư thế đúng. */
export const INCORRECT_STABLE_MS = 500;
/** Khen mỗi khi giữ đúng thêm chừng này giây. */
export const HOLD_MILESTONE_SEC = 10;

export interface RepRow {
  rep: number;
  correct: boolean;
  /** errorType của các lỗi trong rep (mã lưu DB qua ruleCode). */
  errors: string[];
  /** Câu báo lỗi (tiếng Việt) để hiển thị / đọc. */
  messages: string[];
}

export interface FrameEvents {
  rep?: RepRow;
  /** Plank: số giây đúng/sai vừa thay đổi (để cập nhật UI). */
  holdChanged?: boolean;
  /** Plank: vừa giữ đúng tư thế ổn định (≥ CORRECT_STABLE_MS) sau một quãng sai / bắt đầu. */
  becameCorrect?: boolean;
  /** Plank: vừa đạt mốc N giây đúng tư thế. */
  milestoneSec?: number;
}

export interface TrackerSnapshot {
  totalReps: number;
  correctReps: number;
  incorrectReps: number;
  reps: RepRow[];
  /** Thống kê lỗi theo câu báo lỗi. */
  errors: { label: string; count: number }[];
  correctHoldSec: number;
  incorrectHoldSec: number;
  holdSec: number;
  /** % đúng: rep đúng / tổng rep, hoặc giây đúng / tổng giây giữ. */
  accuracy: number;
}

export class WorkoutTracker {
  private readonly mode: "reps" | "hold";
  private readonly repCounter: RepCounter | null;

  private reps: RepRow[] = [];
  private errorCounts = new Map<string, number>();
  private correctHoldMs = 0;
  private incorrectHoldMs = 0;
  private lastFrameAt = 0;
  private lastShownCorrectSec = 0;
  private lastShownIncorrectSec = 0;
  private nextMilestoneSec = HOLD_MILESTONE_SEC;
  private postureCorrect: boolean | null = null;
  private postureSince = 0;
  private announcedCorrect = false;

  constructor(mode: "reps" | "hold", repCounter: RepCounter | null) {
    this.mode = mode;
    this.repCounter = repCounter;
  }

  /** Gọi mỗi frame khi buổi tập đang chạy và thấy người trong khung hình. */
  onFrame(now: number, analysis: PostureResult, movementAngle: number): FrameEvents {
    const events: FrameEvents = {};

    if (this.mode === "reps" && this.repCounter) {
      const rep = this.repCounter.update(movementAngle, analysis.errors);
      if (rep) events.rep = this.recordRep(rep);
    }

    if (this.mode === "hold") {
      if (this.lastFrameAt > 0) {
        const dt = now - this.lastFrameAt;
        if (dt > 0 && dt <= MAX_FRAME_GAP_MS) {
          if (analysis.isCorrect) this.correctHoldMs += dt;
          else this.incorrectHoldMs += dt;
        }
      }
      this.lastFrameAt = now;

      // trạng thái tư thế ổn định (chống nháy 1-2 frame)
      if (this.postureCorrect !== analysis.isCorrect) {
        this.postureCorrect = analysis.isCorrect;
        this.postureSince = now;
      }
      const stableFor = now - this.postureSince;
      if (analysis.isCorrect && !this.announcedCorrect && stableFor >= CORRECT_STABLE_MS) {
        this.announcedCorrect = true;
        events.becameCorrect = true;
      } else if (!analysis.isCorrect && this.announcedCorrect && stableFor >= INCORRECT_STABLE_MS) {
        this.announcedCorrect = false;
      }

      if (!analysis.isCorrect) {
        for (const e of analysis.errors) this.countErrorOncePerEpisode(e, now);
      } else {
        this.errorEpisode = null;
      }

      const c = this.correctHoldSec, w = this.incorrectHoldSec;
      if (c !== this.lastShownCorrectSec || w !== this.lastShownIncorrectSec) {
        this.lastShownCorrectSec = c;
        this.lastShownIncorrectSec = w;
        events.holdChanged = true;
      }
      if (c >= this.nextMilestoneSec) {
        events.milestoneSec = this.nextMilestoneSec;
        this.nextMilestoneSec += HOLD_MILESTONE_SEC;
      }
    }

    return events;
  }

  /** Mất người, tạm dừng hoặc tab bị ẩn: frame kế tiếp không được nối thời gian với frame trước. */
  markGap(): void {
    this.lastFrameAt = 0;
    this.postureCorrect = null;
    this.announcedCorrect = false;
    this.errorEpisode = null;
  }

  /** Nhận diện lại người tập sau khi mất: giữ nguyên kết quả, chỉ bỏ rep đang dở. */
  resumeAfterLoss(): void {
    this.markGap();
    this.repCounter?.resetCycle();
  }

  get correctHoldSec(): number {
    return Math.floor(this.correctHoldMs / 1000);
  }

  get incorrectHoldSec(): number {
    return Math.floor(this.incorrectHoldMs / 1000);
  }

  snapshot(): TrackerSnapshot {
    const totalReps = this.reps.length;
    const correctReps = this.reps.filter((r) => r.correct).length;
    const correctHoldSec = this.correctHoldSec;
    const incorrectHoldSec = this.incorrectHoldSec;
    const holdSec = correctHoldSec + incorrectHoldSec;
    let accuracy: number;
    if (this.mode === "hold") accuracy = holdSec > 0 ? Math.round((correctHoldSec / holdSec) * 100) : 0;
    else accuracy = totalReps > 0 ? Math.round((correctReps / totalReps) * 100) : 0;
    return {
      totalReps,
      correctReps,
      incorrectReps: totalReps - correctReps,
      reps: [...this.reps],
      errors: [...this.errorCounts.entries()].map(([label, count]) => ({ label, count })),
      correctHoldSec,
      incorrectHoldSec,
      holdSec,
      accuracy,
    };
  }

  // ---------- nội bộ ----------

  /** Plank: 1 lần sai tư thế liên tục chỉ tính 1 lỗi (không đếm theo từng frame). */
  private errorEpisode: string | null = null;

  private countErrorOncePerEpisode(e: PostureError, now: number): void {
    if (this.errorEpisode === e.errorType) return;
    if (now - this.postureSince < INCORRECT_STABLE_MS) return; // chưa ổn định, có thể chỉ là nhiễu
    this.errorEpisode = e.errorType;
    this.errorCounts.set(e.message, (this.errorCounts.get(e.message) ?? 0) + 1);
  }

  private recordRep(rep: RepResult): RepRow {
    const row: RepRow = {
      rep: this.reps.length + 1,
      correct: rep.correct,
      errors: rep.errors.map((e) => e.errorType),
      messages: rep.errors.map((e) => e.message),
    };
    this.reps.push(row);
    for (const m of row.messages) this.errorCounts.set(m, (this.errorCounts.get(m) ?? 0) + 1);
    return row;
  }
}
