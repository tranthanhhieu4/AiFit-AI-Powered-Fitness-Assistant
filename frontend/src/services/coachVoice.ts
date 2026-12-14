// ============================================================
// coachVoice.ts — Giọng đọc AI coach (Text-to-Speech)
// Dùng Web Speech API có sẵn trong Chrome/Edge — KHÔNG cần cài thư viện,
// không cần API key, miễn phí, đọc offline bằng giọng local của Windows.
//
// Thiết kế chống spam (WorkoutPage cứ gọi thoải mái, hàm tự giới hạn):
//   - Cùng 1 câu: tối đa đọc 1 lần / 6 giây (tránh nhắc đi nhắc lại liên tục)
//   - 2 câu khác nhau: cách nhau tối thiểu 1.2 giây (tránh lỗi nhấp nháy A↔B)
//   - "Mới nhất thắng": lỗi mới đè lên câu đang đọc (coach phản ứng tức thì)
//   - Mọi thứ bọc try/catch: TTS hỏng cũng KHÔNG BAO GIỜ làm vỡ buổi tập
//   - Bật/tắt lưu vào localStorage (key: aifit_voice_enabled) → F5 vẫn nhớ
// ============================================================

const REPEAT_COOLDOWN_MS = 6_000; // cùng 1 câu: chờ tối thiểu 6s mới nhắc lại
const MIN_INTERVAL_MS = 1_200;    // 2 câu khác nhau: cách nhau tối thiểu 1.2s
const LS_KEY = "aifit_voice_enabled";

let enabled = (() => {
  try { return localStorage.getItem(LS_KEY) !== "0"; } // mặc định BẬT nếu chưa từng lưu
  catch { return true; }
})();

// Khóa theo gói (Free không có giọng nói) — KHÔNG lưu localStorage, khác với bật/tắt của người dùng
let locked = false;

let lastSpokenText = "";  // câu gần nhất đã đọc (để tính cooldown 6s)
let lastSpokenAt = 0;     // thời điểm bắt đầu đọc câu gần nhất

// ---------- Chọn giọng đọc tốt nhất có trên máy ----------
// Ưu tiên: giọng tiếng Việt → giọng "Natural/Online" của Edge (HoaiMy/NamMinh
// nghe tự nhiên nhất) → bất kỳ giọng vi nào. Không có giọng vi → dùng giọng
// mặc định (vẫn đọc được, chỉ hơi acccent tiếng Anh).
function pickVoice(): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis.getVoices();
  const vi = voices.filter((v) => (v.lang || "").toLowerCase().startsWith("vi"));
  if (vi.length === 0) return null;
  const hoaiMy = vi.find((v) => /hoaimy/i.test(v.name));   // Microsoft HoaiMy — nữ
  const namMinh = vi.find((v) => /namminh/i.test(v.name)); // Microsoft NamMinh — nam
  const natural = vi.find((v) => /natural|online/i.test(v.name));
  return hoaiMy || namMinh || natural || vi[0];
}

// Danh sách voice trong Chrome load bất đồng bộ → phải "làm ấm" trước và nghe
// sự kiện voiceschanged để khi voice sẵn sàng thì lần đọc sau dùng được ngay.
if (typeof window !== "undefined" && "speechSynthesis" in window) {
  try {
    pickVoice();
    window.speechSynthesis.onvoiceschanged = () => { pickVoice(); };
  } catch { /* im lặng */ }
}

// ---------- API công khai ----------
export const coachVoice = {
  /**
   * Đọc 1 câu ra loa. Gọi mỗi khung hình (30-60 lần/giây) cũng an toàn — tự chặn spam.
   * priority = true: câu quan trọng (kết quả từng rep, đếm ngược, tạm dừng) — bỏ qua
   * khoảng chờ 1.2s / 6s, chỉ chặn đúng câu đó lặp lại trong 1s.
   */
  speak(text: string, opts?: { priority?: boolean }): void {
    if (!enabled || locked || !text) return;
    try {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
      const synth = window.speechSynthesis;
      const now = Date.now();
      const isSame = text === lastSpokenText;

      if (opts?.priority) {
        if (isSame && now - lastSpokenAt < 1_000) return;
      } else {
        // Chống spam: cùng câu phải chờ 6s; câu mới phải cách câu trước 1.2s
        if (isSame && now - lastSpokenAt < REPEAT_COOLDOWN_MS) return;
        if (!isSame && now - lastSpokenAt < MIN_INTERVAL_MS) return;
      }

      synth.cancel(); // "mới nhất thắng": ngừng câu đang đọc, chuyển sang câu mới
      const u = new SpeechSynthesisUtterance(text);
      const voice = pickVoice();
      if (voice) u.voice = voice;
      u.lang = voice?.lang || "vi-VN";
      u.rate = 1.05; // đọc nhanh nhẹn hơn chút cho kịp nhịp tập
      u.volume = 1;
      synth.speak(u);

      lastSpokenText = text;
      lastSpokenAt = now;
    } catch { /* TTS lỗi thì bỏ qua — không bao giờ làm gián đoạn buổi tập */ }
  },

  /** Bật/tắt giọng đọc (WorkoutPage gọi khi bấm nút 🔊/🔇). */
  setEnabled(on: boolean): void {
    enabled = on;
    try { localStorage.setItem(LS_KEY, on ? "1" : "0"); } catch { /* bỏ qua */ }
    if (!on) coachVoice.stop(); // tắt là im NGAY, không chờ câu hiện tại đọc xong
  },

  /** Khóa / mở giọng nói theo gói dịch vụ (gói Free bị khóa). */
  setLocked(on: boolean): void {
    locked = on;
    if (on) coachVoice.stop();
  },

  /** Đang bật hay tắt (WorkoutPage dùng để khởi tạo trạng thái nút lúc mở trang). */
  isEnabled(): boolean {
    return enabled;
  },

  /** Ngừng đọc ngay (gọi khi rời trang / bấm Stop / bấm tắt tiếng). */
  stop(): void {
    try { window.speechSynthesis?.cancel(); } catch { /* bỏ qua */ }
  },
};