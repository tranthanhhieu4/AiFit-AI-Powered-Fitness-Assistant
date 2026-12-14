import type { WorkoutSession } from '../types';

/**
 * Nhận xét của huấn luyện viên AI sau buổi tập — sinh từ SỐ LIỆU THẬT của buổi đó
 * (bài tập, số rep / số giây đúng–sai, lỗi gặp nhiều nhất, thời lượng), không phải câu cố định.
 * Trả về danh sách câu ngắn; câu đầu là kết luận, các câu sau là điểm cần sửa / lời khuyên.
 */
export function buildCoachComment(session: WorkoutSession): string[] {
  const isHold = session.totalReps === 0 && (session.correctHoldSec !== undefined || session.exercise === 'Plank');
  const lines: string[] = [];
  const topError = [...(session.errors ?? [])].sort((a, b) => b.count - a.count)[0];

  if (isHold) {
    const ok = session.correctHoldSec ?? 0;
    const bad = session.incorrectHoldSec ?? 0;
    const total = ok + bad;
    if (total === 0) {
      return ['Buổi này AI chưa ghi nhận được thời gian giữ plank nào. Hãy đặt camera nhìn ngang người để thấy rõ vai, hông và cổ chân rồi thử lại nhé.'];
    }
    const pct = Math.round((ok / total) * 100);
    if (pct >= 85) lines.push(`Rất tốt! Bạn giữ đúng tư thế ${ok} giây trên tổng ${total} giây (${pct}%) — thân người thẳng hàng ổn định.`);
    else if (pct >= 60) lines.push(`Khá ổn: ${ok} giây đúng tư thế, ${bad} giây sai (${pct}% đúng). Khi thấy mỏi, nghỉ ngắn rồi vào lại tư thế thay vì cố giữ sai.`);
    else lines.push(`Thời gian sai tư thế (${bad} giây) còn nhiều hơn mức nên có so với ${ok} giây đúng (${pct}%). Ưu tiên giữ đúng tư thế hơn là giữ lâu.`);
    if (topError) lines.push(`Lỗi gặp nhiều nhất: ${lowerFirst(topError.label)} (${topError.count} lần).`);
    lines.push(ok < 20
      ? 'Mục tiêu buổi sau: giữ đúng tư thế liên tục 20–30 giây, nghỉ 30 giây rồi lặp lại 3 hiệp.'
      : `Mục tiêu buổi sau: tăng lên khoảng ${ok + 10} giây đúng tư thế.`);
    return lines;
  }

  const total = session.totalReps;
  const correct = session.correctReps;
  const wrong = session.incorrectReps ?? total - correct;
  if (total === 0) {
    return [`Buổi này AI chưa đếm được rep ${session.exercise} nào. Hãy thực hiện trọn biên độ (xuống hết rồi lên hẳn) và đứng sao cho camera thấy toàn thân nhé.`];
  }

  const pct = Math.round((correct / total) * 100);
  if (pct >= 85) lines.push(`Buổi tập chất lượng cao: ${correct}/${total} rep ${session.exercise} đúng kỹ thuật (${pct}%).`);
  else if (pct >= 60) lines.push(`Bạn hoàn thành ${total} rep, trong đó ${correct} rep đúng và ${wrong} rep chưa chuẩn (${pct}%). Kỹ thuật đã ổn, cần đều hơn.`);
  else lines.push(`Có ${wrong}/${total} rep chưa đúng kỹ thuật (chỉ ${pct}% đúng). Nên tập chậm lại và tập trung vào form trước khi tăng số lượng.`);

  if (topError) {
    lines.push(`Lỗi gặp nhiều nhất: ${lowerFirst(topError.label)} (${topError.count} lần).`);
  } else if (wrong === 0) {
    lines.push('Không có rep nào mắc lỗi — giữ nguyên nhịp độ và biên độ này.');
  }

  const secPerRep = session.durationSec > 0 ? session.durationSec / total : 0;
  if (secPerRep > 0 && secPerRep < 1.5) lines.push('Nhịp tập khá nhanh (dưới 1,5 giây/rep) — hạ người chậm 2–3 giây để kiểm soát tốt hơn.');

  lines.push(pct >= 85
    ? `Mục tiêu buổi sau: tăng lên ${total + 3}–${total + 5} rep với cùng chất lượng.`
    : `Mục tiêu buổi sau: đạt từ ${Math.min(100, pct + 10)}% rep đúng, giữ nguyên số lượng ${total} rep.`);
  return lines;
}

function lowerFirst(s: string): string {
  return s ? s.charAt(0).toLowerCase() + s.slice(1) : s;
}
