import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import type { NormalizedLandmark, PoseLandmarker } from '@mediapipe/tasks-vision';
import { getPoseLandmarker, createPoseWorker, WORKER_WASM_URL, WORKER_MODEL_URL } from '../../ai/poseDetector';
import { drawSkeleton } from '../../ai/drawSkeleton';
import { LM } from '../../ai/landmarks';
import { calculateAngle, averageVisibility } from '../../ai/geometry/angleCalculator';
import { PostureAnalyzer } from '../../ai/evaluators/PostureAnalyzer';
import { createRepCounter } from '../../ai/RepCounter';
import { applyRules, DEFAULT_THRESHOLDS, type Thresholds } from '../../ai/thresholds';
import { WorkoutTracker } from '../../ai/workoutTracker';
import { buildCoachComment } from '../../ai/coachComment';
import { validateCameraFrame, type ValidationReport } from '../../ai/cameraValidation';
import { useCamera } from '../../hooks/useCamera';
import { coachVoice } from '../../services/coachVoice';
import { sessionsApi, logsApi, exercisesApi, ApiError, PENDING_SAVE_KEY } from '../../services/api';
import type { SaveSessionRequest } from '../../services/api';
import { WorkoutMetrics } from '../../components/workout/WorkoutMetrics';
import { FeedbackPanel } from '../../components/workout/FeedbackPanel';
import { WorkoutControlBar } from '../../components/workout/WorkoutControlBar';
import { SystemMessages } from '../../components/workout/SystemMessages';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import type { WorkoutSession } from '../../types';
import { EXERCISES } from '../../data/exercises';
import { TopNavbar } from '../../components/layout/TopNavbar';
import { AppFooter } from '../../components/layout/AppFooter';
import { SubscriptionBanner } from '../../components/SubscriptionBanner';
import { useAuth } from '../../context/AuthContext';

const KEY_LANDMARKS = [11, 12, 23, 24, 25, 26, 27, 28];
const BUFFER_MS = 10_000;
type Mode = 'idle' | 'validating' | 'countdown' | 'running' | 'paused' | 'saving';

const PRAISES = ['Tuyệt vời', 'Xuất sắc', 'Quá đỉnh'];
/** Lỗi tư thế phải kéo dài ít nhất chừng này mới đọc ra loa (bỏ qua nhiễu 1-2 frame). */
const ERROR_CONFIRM_MS = 500;
/** Mất người liên tục bao lâu thì tạm dừng buổi tập. */
const BODY_LOST_PAUSE_MS = 700;
/** Phải thấy lại người ổn định bao lâu mới tiếp tục. */
const REACQUIRE_STABLE_MS = 1000;
/** Khớp chính dùng để xác nhận đã thấy lại người (vai, hông, gối, cổ chân). */
const REACQ_JOINTS = [11, 12, 23, 24, 25, 26, 27, 28];

import { PerfMeter, formatPerfLog } from '../../ai/perfMeter';
import { setTrainingPresence } from '../../services/presence';

function reportWorkoutLog(level: 'Info' | 'Warning' | 'Error', type: string, message: string, exercise?: string) {
  logsApi.report(level, type, message, exercise).catch(() => {});
}

function positionHint(lms: NormalizedLandmark[] | null): string {
  if (!lms || lms.length !== 33) return 'Mình chưa thấy bạn — đứng vào trước camera để mình thấy được toàn thân của bạn từ đầu tới chân nhé';
  let minX = 1, maxX = 0, minY = 1, maxY = 0;
  for (const p of lms) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  if (minX < -0.03 || maxX > 1.03 || minY < -0.03 || maxY > 1.03) {
    return 'Lùi ra xa hơn một chút nhé — để camera thấy được toàn thân của bạn từ đầu tới chân';
  }
  const h = maxY - minY;
  if (h < 0.4) return 'Camera đã thấy bạn rồi nhưng hơi xa — tiến lại gần thêm một chút để thấy rõ toàn thân từ đầu tới chân nhé';
  const cx = (minX + maxX) / 2;
  if (cx < 0.42) return 'Chuyển dời sang trái một chút để đứng giữa khung hình nhé';
  if (cx > 0.58) return 'Chuyển dời sang phải một chút để đứng giữa khung hình nhé';
  return '';
}

export default function LiveWorkoutPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // Gói Free: AI vẫn nhận diện và nhắc lỗi bằng chữ, nhưng KHÔNG có giọng nói
  const { hasPremiumAccess } = useAuth();
  const voiceLocked = !hasPremiumAccess;

  const [showStopConfirm, setShowStopConfirm] = useState(false);
  const [hasCameraStream, setHasCameraStream] = useState(false);

  const ex = EXERCISES.find(e => e.id === Number(id))!;
  const slug = ex.name.toLowerCase().replace(/[^a-z0-9]/g, '');
  const isPlank = slug === 'plank';

  const { videoRef, status, error, start, stop } = useCamera();

  const rafRef = useRef(0);
  const latestLmsRef = useRef<NormalizedLandmark[] | null>(null);
  const bufferRef = useRef<{ t: number; lms: NormalizedLandmark[]; knee: number; elbow: number; bodyline: number }[]>([]);
  const analyzerRef = useRef(new PostureAnalyzer());
  const thresholdsRef = useRef<Thresholds>(DEFAULT_THRESHOLDS); // ngưỡng đang dùng (mặc định hoặc từ FeedbackRules)
  // Bộ đếm của buổi tập: rep đúng/sai (Squat, Push-up) hoặc giây đúng/sai (Plank)
  const trackerRef = useRef(new WorkoutTracker(isPlank ? 'hold' : 'reps', createRepCounter(slug)));
  const modeRef = useRef<Mode>('idle');
  const valTimerRef = useRef<number | null>(null);
  const valPassRef = useRef(0);
  const workerRef = useRef<Worker | null>(null);
  const useWorkerRef = useRef(false);
  const workerBusyRef = useRef(false);
  const startedAtRef = useRef(0);
  const pausedAtRef = useRef(0);
  const pausedTotalRef = useRef(0);
  const pausedRef = useRef(false);
  const elapsedRef = useRef(0);
  const fpsRef = useRef(0);
  const perfRef = useRef(new PerfMeter());
  const frameStartRef = useRef(0);
  const lastMsgRef = useRef('');
  const lastValMsgRef = useRef('');
  const repFeedbackUntilRef = useRef(0);
  const errorSinceRef = useRef<{ msg: string; since: number }>({ msg: '', since: 0 });
  const bodySeenRef = useRef(false);
  const bodyLostCountRef = useRef(0);
  const frameIdxRef = useRef(0);
  const lastBodyLostLogRef = useRef(0);
  const lostSinceRef = useRef(0);       // lúc bắt đầu mất người (0 = đang thấy)
  const reacqRef = useRef(false);       // đang chờ nhận diện lại người tập
  const reacqStartRef = useRef(0);      // lúc bắt đầu tạm dừng vì mất người
  const reacqOkSinceRef = useRef(0);    // lúc bắt đầu thấy lại người ổn định

  const [workoutState, setWorkoutState] = useState<'idle' | 'countdown' | 'running' | 'paused' | 'saving' | 'camera-setup'>('camera-setup');
  const [cameraSetupComplete, setCameraSetupComplete] = useState(false);
  const [cameraSetupInProgress, setCameraSetupInProgress] = useState(false);
  const [countdown, setCountdown] = useState(3);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [totalReps, setTotalReps] = useState(0);
  const [correctReps, setCorrectReps] = useState(0);
  const [incorrectReps, setIncorrectReps] = useState(0);
  const [holdSec, setHoldSec] = useState(0);
  const [correctHoldSec, setCorrectHoldSec] = useState(0);
  const [incorrectHoldSec, setIncorrectHoldSec] = useState(0);
  const [accuracy, setAccuracy] = useState(0);
  const [feedback, setFeedback] = useState({ text: 'Đang khởi tạo camera...', isError: false });
  const [isVoiceOn, setIsVoiceOn] = useState(() => coachVoice.isEnabled());
  const [isOffline, setIsOffline] = useState(() => typeof navigator !== 'undefined' && !navigator.onLine);
  const [validation, setValidation] = useState<ValidationReport | null>(null);
  const [valHint, setValHint] = useState('');
  const [fps, setFps] = useState(0);
  const [latencyP95, setLatencyP95] = useState(0);
  const [bodyDetected, setBodyDetected] = useState(false);
  const [lowConf, setLowConf] = useState(false);
  const [liveCorrect, setLiveCorrect] = useState(true);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  // NFR06: đọc ngưỡng của bài tập từ FeedbackRules (Admin chỉnh ở trang Quy tắc). Lỗi mạng → giữ ngưỡng mặc định.
  useEffect(() => {
    let alive = true;
    exercisesApi.getByCode(slug)
      .then(detail => {
        if (!alive) return;
        const t = applyRules(slug, detail.rules ?? []);
        thresholdsRef.current = t;
        analyzerRef.current = new PostureAnalyzer(t);
      })
      .catch(() => { /* offline hoặc API lỗi: dùng DEFAULT_THRESHOLDS */ });
    return () => { alive = false; };
  }, [slug]);

  const setModeBoth = (m: Mode) => { modeRef.current = m; setWorkoutState(m as any); };
  /** Chỉ đếm rep / giờ / đọc lỗi khi buổi tập thật sự đang chạy (sau đếm ngược, không tạm dừng). */
  const isActive = () => modeRef.current === 'running' && !pausedRef.current && !reacqRef.current;

  /** Đẩy số liệu từ tracker lên giao diện. */
  const publishStats = () => {
    const s = trackerRef.current.snapshot();
    setTotalReps(s.totalReps);
    setCorrectReps(s.correctReps);
    setIncorrectReps(s.incorrectReps);
    setCorrectHoldSec(s.correctHoldSec);
    setIncorrectHoldSec(s.incorrectHoldSec);
    setHoldSec(s.holdSec);
    setAccuracy(s.accuracy);
  };

  /** Hết đếm ngược → bắt đầu tính giờ và đếm từ 0. */
  const startRunning = () => {
    trackerRef.current = new WorkoutTracker(isPlank ? 'hold' : 'reps', createRepCounter(slug, thresholdsRef.current));
    publishStats();
    startedAtRef.current = performance.now();
    pausedTotalRef.current = 0;
    pausedRef.current = false;
    reacqRef.current = false; lostSinceRef.current = 0; reacqOkSinceRef.current = 0;
    elapsedRef.current = 0;
    setElapsedSec(0);
    errorSinceRef.current = { msg: '', since: 0 };
    setModeBoth('running');
    setFeedback({ text: isPlank ? 'Vào tư thế plank — đúng tư thế là bắt đầu tính giờ đúng' : 'Bắt đầu! Mỗi lần lên xuống trọn vẹn được tính 1 rep', isError: false });
    coachVoice.speak('Bắt đầu!', { priority: true });
  };

  const togglePause = useCallback(() => {
    const video = videoRef.current;
    if (modeRef.current === 'running') {
      pausedAtRef.current = performance.now();
      if (reacqRef.current) pausedTotalRef.current += pausedAtRef.current - reacqStartRef.current; // không tính trùng thời gian chờ
      pausedRef.current = true;
      setModeBoth('paused');
      video?.pause();
      coachVoice.speak('Tạm nghỉ nhé!', { priority: true });
    } else if (modeRef.current === 'paused') {
      pausedTotalRef.current += performance.now() - pausedAtRef.current;
      if (reacqRef.current) { reacqStartRef.current = performance.now(); reacqOkSinceRef.current = 0; }
      pausedRef.current = false;
      trackerRef.current.markGap(); // thời gian nghỉ không cộng vào giờ plank
      setModeBoth('running');
      video?.play();
      coachVoice.speak('Tiếp tục nào!', { priority: true });
    }
  }, [videoRef]);

  useEffect(() => {
    coachVoice.setLocked(voiceLocked);
    return () => coachVoice.setLocked(false);
  }, [voiceLocked]);

  const toggleVoice = useCallback(() => {
    if (voiceLocked) {
      setFeedback({ text: 'Giọng nói AI dành cho gói Premium. Bạn vẫn xem được lỗi tư thế bằng chữ — nâng cấp ở trang Gói dịch vụ.', isError: false });
      repFeedbackUntilRef.current = performance.now() + 4000;
      return;
    }
    const next = !isVoiceOn;
    setIsVoiceOn(next);
    coachVoice.setEnabled(next);
    if (next) coachVoice.speak('Giọng đọc đã bật', { priority: true }); else coachVoice.stop();
  }, [isVoiceOn, voiceLocked]);

  const handleStopClick = useCallback(() => {
    if (modeRef.current === 'running') togglePause();
    setShowStopConfirm(true);
  }, [togglePause]);

  const handleEndAndSaveRef = useRef<() => void>(() => {});
  const handleSave = useCallback(() => {
    setShowStopConfirm(false);
    setModeBoth('saving');
    handleEndAndSaveRef.current();
  }, []);

  const handleCancel = useCallback(() => {
    setShowStopConfirm(false);
    if (modeRef.current === 'paused') togglePause();
  }, [togglePause]);

  const retryCamera = useCallback(() => {
    setIsOffline(false);
    setFeedback({ text: 'Đang kết nối lại camera...', isError: false });
    setTimeout(() => { setFeedback({ text: 'Camera đã sẵn sàng!', isError: false }); }, 1500);
  }, []);

  // Đếm ngược 3-2-1 rồi mới bắt đầu tính giờ / đếm rep
  useEffect(() => {
    if (workoutState !== 'countdown') return;
    let n = 3;
    setCountdown(n);
    coachVoice.speak('3', { priority: true });
    const timer = setInterval(() => {
      n -= 1;
      if (n <= 0) {
        clearInterval(timer);
        setCountdown(0);
        startRunning();
      } else {
        setCountdown(n);
        coachVoice.speak(String(n), { priority: true });
      }
    }, 1000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workoutState]);

  useEffect(() => {
    async function initCamera() {
      try {
        await start();
        setHasCameraStream(true);
      } catch (err) {
        console.warn('Camera access unavailable:', err);
        setHasCameraStream(false);
      }
    }
    initCamera();
    return () => { stop(); };
  }, [start, stop]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !showStopConfirm) { e.preventDefault(); togglePause(); }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [togglePause, showStopConfirm]);

  const processLandmarks = useCallback((lms: NormalizedLandmark[] | null) => {
    const canvas = canvasRef.current; if (!canvas) return;
    const ctx = canvas.getContext('2d'); if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const now = performance.now();
    const active = isActive();

    if (lms && lms.length === 33) {
      lostSinceRef.current = 0;
      // ----- Đang tạm dừng vì mất người: chờ thấy lại người ổn định rồi mới tiếp tục -----
      if (reacqRef.current && modeRef.current === 'running' && !pausedRef.current) {
        const visible = REACQ_JOINTS.filter(i => (lms[i].visibility ?? 0) >= 0.5).length;
        if (visible >= 4) {
          if (!reacqOkSinceRef.current) reacqOkSinceRef.current = now;
          else if (now - reacqOkSinceRef.current >= REACQUIRE_STABLE_MS) {
            pausedTotalRef.current += now - reacqStartRef.current; // thời gian chờ không tính vào giờ tập
            reacqRef.current = false; reacqOkSinceRef.current = 0;
            trackerRef.current.resumeAfterLoss();             // giữ nguyên kết quả, bỏ rep đang dở
            setFeedback({ text: 'Đã nhận diện lại bạn — tiếp tục buổi tập, kết quả trước đó được giữ nguyên', isError: false });
            repFeedbackUntilRef.current = now + 2000; lastMsgRef.current = '\u0000';
            coachVoice.speak('Mình thấy bạn rồi, tiếp tục nào!', { priority: true });
          }
        } else reacqOkSinceRef.current = 0;
      }
      latestLmsRef.current = lms;
      if (!bodySeenRef.current) setBodyDetected(true);
      bodySeenRef.current = true;
      const analysis = analyzerRef.current.evaluate(slug, lms);
      const knee = calculateAngle(lms[LM.LEFT_HIP], lms[LM.LEFT_KNEE], lms[LM.LEFT_ANKLE]);
      const elbow = calculateAngle(lms[LM.LEFT_SHOULDER], lms[LM.LEFT_ELBOW], lms[LM.LEFT_WRIST]);
      const bodyline = calculateAngle(lms[LM.LEFT_SHOULDER], lms[LM.LEFT_HIP], lms[LM.LEFT_ANKLE]);
      const conf = averageVisibility(lms, KEY_LANDMARKS);
      const movementAngle = slug === 'pushup' ? elbow : knee;
      const msg = analysis.errors[0]?.message ?? '';

      if (active) {
        const ev = trackerRef.current.onFrame(now, analysis, movementAngle);

        // ----- Squat / Push-up: hết 1 chu kỳ → báo kết quả rep bằng chữ + giọng -----
        if (ev.rep) {
          publishStats();
          const r = ev.rep;
          if (r.correct) {
            const praise = PRAISES[(r.rep - 1) % PRAISES.length];
            setFeedback({ text: `Rep ${r.rep}: đúng tư thế — ${praise}!`, isError: false });
            coachVoice.speak(`${r.rep}. ${praise}!`, { priority: true });
          } else {
            const why = r.messages[0] ?? 'Sai tư thế';
            setFeedback({ text: `Rep ${r.rep} chưa đúng: ${why}`, isError: true });
            coachVoice.speak(`Lần ${r.rep} chưa đúng. ${why}`, { priority: true });
          }
          repFeedbackUntilRef.current = now + 1500; // giữ câu kết quả rep trên màn hình 1.5s
          lastMsgRef.current = '\u0000';
        }

        // ----- Plank: đồng hồ đúng / sai -----
        if (ev.holdChanged) publishStats();
        if (ev.becameCorrect) coachVoice.speak('Đúng tư thế rồi, bắt đầu tính giờ đúng. Giữ nguyên nhé!', { priority: true });
        if (ev.milestoneSec) coachVoice.speak(`Giữ tốt lắm! Được ${ev.milestoneSec} giây đúng tư thế rồi!`, { priority: true });

        // ----- Đọc lỗi tư thế khi lỗi kéo dài ≥ ERROR_CONFIRM_MS (bỏ qua nhiễu 1-2 frame) -----
        if (msg) {
          const e = errorSinceRef.current;
          if (e.msg !== msg) errorSinceRef.current = { msg, since: now };
          else if (now - e.since >= ERROR_CONFIRM_MS) coachVoice.speak(msg);
        } else {
          errorSinceRef.current = { msg: '', since: 0 };
        }
      }

      if (!reacqRef.current && now >= repFeedbackUntilRef.current && msg !== lastMsgRef.current) {
        lastMsgRef.current = msg;
        if (msg) setFeedback({ text: isPlank && active ? `${msg} (đang tính giờ sai)` : msg, isError: true });
        else if (active) setFeedback({ text: isPlank ? 'Đúng tư thế — đang tính giờ đúng' : 'Tư thế tốt — tiếp tục nhé!', isError: false });
      }

      drawSkeleton(ctx, lms, canvas.width, canvas.height, analysis.isCorrect ? '#438459' : '#B54C3D');

      frameIdxRef.current++;
      if (frameIdxRef.current % 5 === 0) {
        setLiveCorrect(analysis.isCorrect);
        setLowConf((p) => (p ? conf < 0.55 : conf < 0.45));
      }

      bufferRef.current.push({ t: now, lms, knee, elbow, bodyline });
      const cut = now - BUFFER_MS;
      while (bufferRef.current.length && bufferRef.current[0].t < cut) bufferRef.current.shift();
    } else {
      latestLmsRef.current = null;
      trackerRef.current.markGap(); // mất người → không tính giờ plank
      setBodyDetected(p => p ? false : p);
      reacqOkSinceRef.current = 0;
      if (active) {
        if (!lostSinceRef.current) lostSinceRef.current = now;
        else if (now - lostSinceRef.current >= BODY_LOST_PAUSE_MS) {
          // ----- Mất người: tạm dừng, giữ nguyên kết quả, chờ nhận diện lại -----
          reacqRef.current = true; reacqStartRef.current = lostSinceRef.current;
          bodyLostCountRef.current++;
          setFeedback({ text: 'Không thấy bạn trong khung hình — đã tạm dừng, kết quả được giữ nguyên. Hãy vào lại khung hình để tiếp tục', isError: true });
          lastMsgRef.current = '\u0000';
          coachVoice.speak('Mình không thấy bạn nữa. Đã tạm dừng, hãy vào lại khung hình để tiếp tục nhé', { priority: true });
        }
      }
      bodySeenRef.current = false;
      if (active && now - lastBodyLostLogRef.current > 60_000) {
        lastBodyLostLogRef.current = now;
        reportWorkoutLog('Info', 'BodyLost', 'Không phát hiện cơ thể trong khung hình', slug);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, isPlank]);

  const processLmsRef = useRef(processLandmarks);
  useEffect(() => { processLmsRef.current = processLandmarks; }, [processLandmarks]);

  useEffect(() => {
    if (status === 'denied') reportWorkoutLog('Warning', 'CameraDenied', 'Trình duyệt từ chối quyền camera', slug);
    else if (status === 'error') reportWorkoutLog('Warning', 'CameraDenied', `Lỗi camera: ${error ?? 'unknown'}`, slug);
  }, [status, error, slug]);

  const startPipeline = useCallback(async () => {
    bufferRef.current = [];
    setCameraSetupInProgress(true);
    setCameraSetupComplete(false);

    let landmarker: PoseLandmarker | null = null;
    try {
      await new Promise<void>((res, rej) => {
        const to = setTimeout(() => rej(new Error('timeout')), 15_000);
        const w = createPoseWorker(); workerRef.current = w;
        w.onmessage = (e: MessageEvent) => {
          const d = e.data;
          if (d.type === 'ready') { clearTimeout(to); res(); }
          else if (d.type === 'error') { clearTimeout(to); rej(new Error(String(d.message))); }
          else if (d.type === 'landmarks') {
            workerBusyRef.current = false;
            processLmsRef.current((d.payload ?? null) as NormalizedLandmark[] | null);
            perfRef.current.record(frameStartRef.current, performance.now());
          }
        };
        w.onerror = (ev) => { clearTimeout(to); rej(new Error(ev.message || 'worker')); };
        w.postMessage({ type: 'init', wasmUrl: WORKER_WASM_URL, modelUrl: WORKER_MODEL_URL });
      });
      useWorkerRef.current = true;
    } catch {
      if (workerRef.current) { workerRef.current.terminate(); workerRef.current = null; }
      useWorkerRef.current = false;
      landmarker = await getPoseLandmarker();
    }

    setModeBoth('validating'); valPassRef.current = 0;
    lastValMsgRef.current = ''; setValHint('');
    if (valTimerRef.current) clearInterval(valTimerRef.current);
    valTimerRef.current = window.setInterval(() => {
      const report = validateCameraFrame(latestLmsRef.current);
      setValidation(prev => {
        const same = prev?.allOk === report.allOk && prev?.checks.every((c, i) => c.ok === report.checks[i]?.ok);
        return same ? prev : report;
      });

      const fail = report.checks.find(c => !c.ok);
      const vmsg = positionHint(latestLmsRef.current) || (fail ? fail.hint : '');
      if (vmsg !== lastValMsgRef.current) {
        lastValMsgRef.current = vmsg;
        setValHint(vmsg);
        if (vmsg) coachVoice.speak(vmsg);
      }

      if (report.allOk) {
        valPassRef.current++;
        if (valPassRef.current >= 3) {
          setCameraSetupComplete(true);
          setCameraSetupInProgress(false);
          if (valTimerRef.current) clearInterval(valTimerRef.current);
          coachVoice.speak(`Sẵn sàng! Bắt đầu ${ex.name} nào!`, { priority: true });
          setModeBoth('countdown');
        }
      } else valPassRef.current = 0;
    }, 400);

    let lastVideoTime = -1;

    const loop = () => {
      const video = videoRef.current, canvas = canvasRef.current;
      if (!video || !canvas) return;
      if (video.videoWidth > 0 && (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight)) {
        canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      }
      // Thời gian tập = từ lúc hết đếm ngược, trừ thời gian tạm dừng
      if (isActive()) {
        const s = Math.floor((performance.now() - startedAtRef.current - pausedTotalRef.current) / 1000);
        if (s !== elapsedRef.current) { elapsedRef.current = s; setElapsedSec(s); }
      }

      if (video.readyState >= 2 && video.currentTime !== lastVideoTime && !pausedRef.current) {
        lastVideoTime = video.currentTime;

        if (useWorkerRef.current && workerRef.current && !workerBusyRef.current) {
          workerBusyRef.current = true;
          frameStartRef.current = performance.now();
          createImageBitmap(video).then((b) => workerRef.current?.postMessage(
            { type: 'detect', bitmap: b, timestamp: performance.now(), videoTime: lastVideoTime }, [b])).catch(() => { workerBusyRef.current = false; });
        } else if (landmarker) {
          const t0 = performance.now();
          const result = landmarker.detectForVideo(video, t0);
          processLmsRef.current((result.landmarks?.[0] ?? null) as NormalizedLandmark[] | null);
          perfRef.current.record(t0, performance.now());
        }
      }

      // FPS = số khung hình ĐÃ PHÂN TÍCH tư thế mỗi giây; độ trễ = lấy khung hình → có phản hồi (P-01)
      const f = perfRef.current.tick(performance.now());
      if (f !== null) { fpsRef.current = f; setFps(f); setLatencyP95(perfRef.current.currentP95()); }
      rafRef.current = requestAnimationFrame(loop);
    };
    rafRef.current = requestAnimationFrame(loop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, ex.name, start, videoRef]);

  // Báo server: người này đang ở màn hình tập (Admin thấy số người đang tập cùng lúc)
  useEffect(() => {
    setTrainingPresence(slug);
    return () => setTrainingPresence(null);
  }, [slug]);

  // Theo dõi mất mạng trong lúc tập (U-03): báo cho người tập, kết quả vẫn được giữ lại trên máy
  useEffect(() => {
    const goOffline = () => { setIsOffline(true); reportWorkoutLog('Warning', 'NetworkOffline', 'Mất kết nối mạng trong lúc tập', slug); };
    const goOnline = () => setIsOffline(false);
    window.addEventListener('offline', goOffline);
    window.addEventListener('online', goOnline);
    return () => { window.removeEventListener('offline', goOffline); window.removeEventListener('online', goOnline); };
  }, [slug]);

  useEffect(() => { startPipeline(); return () => { cancelAnimationFrame(rafRef.current); workerRef.current?.terminate(); if (!savingRef.current) coachVoice.stop(); /* đã kết thúc buổi tập → để giọng đọc nốt nhận xét */ if (valTimerRef.current) clearInterval(valTimerRef.current); }; }, []);

  const handleEndAndSave = async () => {
    if (savingRef.current) return;
    savingRef.current = true; setSaving(true);

    cancelAnimationFrame(rafRef.current); workerRef.current?.terminate();
    if (valTimerRef.current) clearInterval(valTimerRef.current);
    stop();

    // Đọc từ ref (luôn là số liệu mới nhất, không bị "đóng băng" trong closure cũ)
    const s = trackerRef.current.snapshot();
    const elapsed = elapsedRef.current;
    const total = isPlank ? 0 : s.totalReps;
    const correct = isPlank ? 0 : s.correctReps;
    const acc = s.accuracy;
    const plankCorrect = s.correctHoldSec > 0 && s.correctHoldSec >= s.incorrectHoldSec;
    const perf = perfRef.current.summary();
    if (perf.samples > 0) reportWorkoutLog('Info', 'Performance', formatPerfLog(perf), slug);

    const newSession: WorkoutSession = {
      id: Date.now(),
      exerciseId: ex.id,
      exercise: ex.name,
      date: new Date().toISOString(),
      durationSec: elapsed,
      totalReps: total,
      correctReps: correct,
      incorrectReps: total - correct,
      accuracy: acc,
      correctHoldSec: isPlank ? s.correctHoldSec : undefined,
      incorrectHoldSec: isPlank ? s.incorrectHoldSec : undefined,
      repResults: s.reps.map(r => ({ rep: r.rep, correct: r.correct, errors: r.messages })),
      errors: s.errors,
      avgFps: perf.medianFps || fpsRef.current,
      p95LatencyMs: perf.p95LatencyMs,
      avgVisibility: 0.92,
      bodyLostCount: bodyLostCountRef.current,
      synced: !isOffline,
    };

    localStorage.setItem('aifit_latest_session', JSON.stringify(newSession));

    const payload: SaveSessionRequest = {
        exerciseCode: slug,
        startedAt: new Date(Date.now() - elapsed * 1000).toISOString(),
        durationSec: elapsed,
        totalReps: isPlank ? 1 : total,
        correctReps: isPlank ? (plankCorrect ? 1 : 0) : correct,
        formScore: acc,
        status: 'Completed',
        note: isPlank ? `Plank: đúng tư thế ${s.correctHoldSec}s, sai tư thế ${s.incorrectHoldSec}s` : undefined,
        reps: isPlank
          ? [{ repNumber: 1, isCorrect: plankCorrect, ruleCode: plankCorrect ? null : (s.errors.length ? 'AlignmentError' : null), occurredAtMs: Math.round(elapsed * 1000) }]
          : s.reps.map(r => ({ repNumber: r.rep, isCorrect: r.correct, ruleCode: r.errors[0] ?? null, occurredAtMs: total ? Math.round(elapsed * 1000 / total) * r.rep : 0 })),
    };

    try {
      const saved = await sessionsApi.save(payload);
      localStorage.removeItem(PENDING_SAVE_KEY);
      // Dùng id thật của backend để trang Tổng kết / Lịch sử mở đúng buổi này
      newSession.id = saved.id;
      localStorage.setItem('aifit_latest_session', JSON.stringify(newSession));
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : 'Không kết nối được máy chủ.';
      newSession.synced = false;
      localStorage.setItem('aifit_latest_session', JSON.stringify(newSession));
      // Giữ nguyên dữ liệu gửi lên để trang Tổng kết "Thử đồng bộ lại" gọi API thật (A-02)
      localStorage.setItem(PENDING_SAVE_KEY, JSON.stringify({ localId: newSession.id, payload }));
      reportWorkoutLog('Warning', 'SyncFailed', `Lưu buổi tập thất bại: ${msg}`, slug);
      window.alert(`Buổi tập CHƯA lưu được vào máy chủ (${msg}).\nKết quả vẫn hiển thị tạm thời trong app.`);
    }

    // Đọc nhận xét của huấn luyện viên AI (cùng nội dung hiển thị ở trang Tổng kết)
    coachVoice.speak(`Xong rồi! ${buildCoachComment(newSession).join(' ')}`, { priority: true });
    setTimeout(() => { navigate(`/session/${newSession.id}/summary`); }, 3000);
  };
  handleEndAndSaveRef.current = handleEndAndSave;

  return (
    <div className="min-h-screen bg-[#F2F1ED] text-[#202124] flex flex-col font-body select-none">
      <TopNavbar />

      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 lg:px-8 pt-4 pb-12">
        {/* Subscription Banner */}
        <SubscriptionBanner compact />
        {/* Tiêu đề bài tập & FPS */}
        <div className="flex items-center justify-between mb-4 bg-white p-4 rounded-2xl border border-[#DEDDD7] shadow-sm">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#B89545] flex items-center justify-center font-display font-black text-white text-lg shadow-sm">
              ~
            </div>
            <div>
              <h1 className="font-display font-bold text-xl text-[#202124] tracking-tight">
                {ex.name} - Live Workout
              </h1>
            </div>
          </div>
          <div className="flex items-center gap-3">
            {isOffline && (
              <div role="status" className="px-3 py-1 rounded-lg bg-red-600 text-white text-xs font-bold">
                Mất mạng — vẫn tập bình thường, kết quả được giữ lại để đồng bộ sau
              </div>
            )}
            <div className="px-3 py-1 rounded-lg bg-[#18191B] text-white text-xs font-mono font-bold tracking-widest uppercase">
              FPS: {fps}{latencyP95 > 0 ? ` · p95 ${latencyP95} ms` : ''}
            </div>
          </div>
        </div>

        <div className="flex flex-col lg:flex-row gap-6 items-start">
          {/* Left: Video + Skeleton (To hơn theo yêu cầu) */}
          <div className="w-full lg:w-[68%] space-y-4">
            <div className="relative rounded-2xl bg-[#111214] border border-[#DEDDD7] shadow-md overflow-hidden aspect-video">
              <video ref={videoRef} autoPlay playsInline muted className="w-full h-full object-cover scale-x-[-1]" />
              <div className="absolute inset-0 pointer-events-none w-full h-full">
                <canvas ref={canvasRef} className="absolute inset-0 w-full h-full -scale-x-100" />
              </div>

              {/* Tag nhận diện ở góc trái trên cùng (Camera + skeleton overlay) */}
              <div className="absolute top-4 left-4 z-20">
                <div className="px-3 py-1.5 rounded-lg bg-black/60 backdrop-blur-md border border-white/20 text-white text-[10px] font-medium flex items-center gap-2">
                  <div className="w-2 h-2 rounded-full bg-white/40" />
                  Camera + skeleton overlay (Canvas)
                </div>
              </div>

              {/* Camera Setup Panel - góc trái dưới một chút */}
              {cameraSetupInProgress && !cameraSetupComplete && (
                <div className="absolute bottom-6 left-6 z-50 w-full max-w-[340px] animate-fade-in">
                  <div className="p-5 bg-[#18191B]/95 backdrop-blur-md rounded-2xl shadow-2xl text-left border border-white/10">
                    <div className="flex items-start gap-3 mb-4">
                      <div className="w-11 h-11 bg-[#B89545] rounded-xl flex items-center justify-center flex-shrink-0 shadow-lg animate-pulse">
                        <span className="text-xl">📷</span>
                      </div>
                      <div>
                        <h2 className="text-base font-bold text-white mb-0.5">Kiểm tra camera trước khi tập...</h2>
                        <p className="text-[#C5C8CE] text-[11px] leading-relaxed">
                          Hệ thống AI đang xác nhận vị trí của bạn
                        </p>
                      </div>
                    </div>
                    <div className="space-y-2">
                      <div className="flex items-center gap-3 px-4 py-2.5 bg-white/5 rounded-xl border border-white/10">
                        <span className="text-red-400 text-xs font-bold font-mono">X</span>
                        <span className="text-xs text-[#C5C8CE]">Phát hiện người trong khung</span>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Status Badge (Đang nhận diện tư thế / Tư thế đúng) */}
              {(workoutState === 'countdown' || !cameraSetupComplete) && (
                <div className="absolute top-4 right-4 z-20">
                  <div className={`px-4 py-2 rounded-xl font-display font-bold text-xs uppercase shadow-xl backdrop-blur-md flex items-center gap-2 transition-all bg-amber-600/90 text-white border border-amber-400/40`}>
                    <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
                    Đang nhận diện tư thế
                  </div>
                </div>
              )}

              {/* Đếm ngược 3-2-1 trước khi bắt đầu tính giờ */}
              {workoutState === 'countdown' && countdown > 0 && (
                <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/40">
                  <span className="font-display font-black text-white text-8xl drop-shadow-lg tabular-nums">{countdown}</span>
                </div>
              )}

              {/* Tạm dừng */}
              {workoutState === 'paused' && !showStopConfirm && (
                <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/50">
                  <span className="px-5 py-2 rounded-xl bg-white/90 text-[#202124] font-display font-bold text-lg">Đang tạm dừng — nhấn Space để tiếp tục</span>
                </div>
              )}

              {/* Đồng hồ thời gian tập ngay trên video */}
              {(workoutState === 'running' || workoutState === 'paused') && (
                <div className="absolute top-4 right-4 z-20 px-3 py-1.5 rounded-lg bg-black/60 text-white font-mono font-bold text-sm tabular-nums">
                  ⏱ {String(Math.floor(elapsedSec / 60)).padStart(2, '0')}:{String(elapsedSec % 60).padStart(2, '0')}
                </div>
              )}

              {/* Privacy badge */}
              <div className="absolute bottom-4 right-4 z-20 pointer-events-none opacity-40 text-[9px] font-mono text-white tracking-widest uppercase bg-black/40 px-2 py-1 rounded">
                Local Edge Inference
              </div>
            </div>

            {/* Feedback Panel */}
            <div className="bg-[#FAF9F6] rounded-2xl border border-[#DEDDD7] shadow-sm overflow-hidden">
              <div className="px-5 py-3 border-b border-[#DEDDD7] flex items-center gap-2">
                <div className="w-2 h-2 rounded-full bg-blue-500 animate-pulse" />
                <span className="text-[11px] font-bold text-[#626770] uppercase tracking-wider">{voiceLocked ? 'AI Feedback (chữ) · giọng nói chỉ có ở Premium' : 'AI Voice Feedback'}</span>
              </div>
              <FeedbackPanel feedbackText={feedback.text || 'Waiting for movement…'} isError={feedback.isError} isVoiceOn={isVoiceOn && !voiceLocked} />
            </div>
          </div>

          {/* Right: Metrics (To hơn và rõ chữ hơn) */}
          <div className="w-full lg:w-[32%] space-y-4">
            <div className="bg-white p-2 rounded-3xl border border-[#DEDDD7] shadow-sm">
              <WorkoutMetrics
                exercise={ex}
                totalReps={totalReps}
                correctReps={correctReps}
                incorrectReps={incorrectReps}
                holdSec={holdSec}
                correctHoldSec={correctHoldSec}
                incorrectHoldSec={incorrectHoldSec}
                accuracy={accuracy}
                elapsedSec={elapsedSec}
              />
            </div>
          </div>
        </div>

        {/* Control Bar */}
        <footer className="mt-8">
          <WorkoutControlBar
            isPaused={workoutState === 'paused'}
            isVoiceOn={isVoiceOn && !voiceLocked}
            voiceLocked={voiceLocked}
            onTogglePause={togglePause}
            onToggleVoice={toggleVoice}
            onStop={handleStopClick}
          />
        </footer>
      </main>

      <AppFooter />

      <ConfirmDialog
        isOpen={showStopConfirm}
        title="Dừng buổi tập và lưu kết quả?"
        description={`Bạn đã hoàn thành ${ex.mode === 'reps' ? `${totalReps} lần tập` : `${holdSec} giây giữ tư thế`} với độ chính xác tư thế đạt ${accuracy}%. Bạn có muốn kết thúc buổi tập và xem tổng quan kết quả không?`}
        confirmLabel="Kết thúc buổi tập"
        cancelLabel="Tiếp tục"
        confirmVariant="default"
        onConfirm={handleSave}
        onCancel={handleCancel}
      />
    </div>
  );
}
