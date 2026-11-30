import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, Square, Loader2, Volume2, VolumeX } from 'lucide-react';
import api from '../api/axios';
import { blobToWav16k, cleanForSpeech } from '../utils/voiceAudio';

/**
 * Chat bằng giọng nói cho SlotAI.
 * - Nói: Web Speech API (Chrome/Edge/Safari) nhận dạng ngay trên trình duyệt; trình duyệt không hỗ trợ
 *   (Firefox, Brave...) thì ghi âm → POST /api/voice/transcribe (Gemini chép lời).
 * - Nghe: câu trả lời của AI cho câu hỏi bằng giọng nói được đọc bằng giọng có sẵn của trình duyệt
 *   (speechSynthesis) nếu máy có giọng đúng ngôn ngữ; không có thì gọi POST /api/voice/speak (Edge TTS).
 * Câu nói nhận dạng được gửi qua onTranscript — đi đúng luồng chat gõ tay (POST /chat/chat).
 */

const SpeechRecognitionImpl = typeof window !== 'undefined'
  ? (window.SpeechRecognition || window.webkitSpeechRecognition)
  : null;
const MAX_RECORD_MS = 15000;
const REPLY_WINDOW_MS = 90000; // chỉ đọc câu trả lời đến trong khoảng này sau khi nói
const AUTO_SPEAK_KEY = 'slothub:voice-autospeak';

/** Giọng đọc của trình duyệt khớp ngôn ngữ (vi-VN / en-US), null nếu máy không có */
const findBrowserVoice = (lang) => {
  if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return null;
  const prefix = lang.slice(0, 2).toLowerCase();
  const voices = window.speechSynthesis.getVoices() || [];
  return voices.find((v) => v.lang?.toLowerCase().replace('_', '-') === lang.toLowerCase())
    || voices.find((v) => v.lang?.toLowerCase().startsWith(prefix))
    || null;
};

const TEXT = {
  vi: {
    mic: 'Nói với SlotAI',
    stop: 'Bấm để gửi',
    listening: 'Đang nghe... nói xong bấm ■ để gửi',
    recording: 'Đang ghi âm... bấm ■ để gửi',
    transcribing: 'Đang nhận dạng giọng nói...',
    noSpeech: 'Mình chưa nghe rõ, bạn thử nói lại nhé!',
    denied: 'Bạn cần cho phép trình duyệt dùng micro nhé!',
    failed: 'Không nhận dạng được giọng nói, thử lại hoặc gõ tin nhắn nhé!',
    speakOn: 'Đang bật đọc câu trả lời — bấm để tắt',
    speakOff: 'Đang tắt đọc câu trả lời — bấm để bật',
    stopSpeaking: 'Dừng đọc',
  },
  en: {
    mic: 'Talk to SlotAI',
    stop: 'Tap to send',
    listening: 'Listening... tap ■ to send',
    recording: 'Recording... tap ■ to send',
    transcribing: 'Transcribing...',
    noSpeech: "I didn't catch that, please try again!",
    denied: 'Please allow microphone access in your browser.',
    failed: "Couldn't recognize your voice, try again or type instead.",
    speakOn: 'Read replies aloud: on — tap to turn off',
    speakOff: 'Read replies aloud: off — tap to turn on',
    stopSpeaking: 'Stop reading',
  },
};

const VoiceChatControls = ({ messages = [], onTranscript, onInterim, disabled = false, locale = 'vi' }) => {
  const tx = TEXT[locale === 'en' ? 'en' : 'vi'];
  const lang = locale === 'en' ? 'en-US' : 'vi-VN';
  const canRecord = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof window.MediaRecorder !== 'undefined';
  const supported = !!SpeechRecognitionImpl || canRecord;

  const [mode, setMode] = useState('idle'); // idle | listening | recording | transcribing
  const [speaking, setSpeaking] = useState(false);
  const [autoSpeak, setAutoSpeak] = useState(() => localStorage.getItem(AUTO_SPEAK_KEY) !== '0');
  const [hint, setHint] = useState('');

  const mountedRef = useRef(true);
  const recognitionRef = useRef(null);
  const recorderRef = useRef(null);
  const stopTimerRef = useRef(null);
  const hintTimerRef = useRef(null);
  const audioRef = useRef(null);
  const audioUrlRef = useRef(null);
  const speakIdRef = useRef(0);
  const awaitingReplyRef = useRef(0);          // thời điểm gửi câu nói gần nhất (0 = không chờ)
  const msgCountRef = useRef(messages.length);
  const callbacksRef = useRef({ onTranscript, onInterim });
  callbacksRef.current = { onTranscript, onInterim };

  const flashHint = useCallback((text) => {
    clearTimeout(hintTimerRef.current);
    setHint(text);
    if (text) hintTimerRef.current = setTimeout(() => mountedRef.current && setHint(''), 4000);
  }, []);

  // ---------- ĐỌC CÂU TRẢ LỜI ----------
  const stopSpeaking = useCallback(() => {
    speakIdRef.current += 1;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    if (window.speechSynthesis) window.speechSynthesis.cancel();
    if (mountedRef.current) setSpeaking(false);
  }, []);

  const speak = useCallback(async (rawText) => {
    const text = cleanForSpeech(rawText);
    if (!text) return;
    stopSpeaking();
    const id = speakIdRef.current;
    setSpeaking(true);
    const done = () => { if (speakIdRef.current === id && mountedRef.current) setSpeaking(false); };
    const speakWithBrowser = (voice) => {
      const u = new window.SpeechSynthesisUtterance(text);
      u.lang = lang;
      if (voice) u.voice = voice;
      u.onend = done;
      u.onerror = done;
      window.speechSynthesis.speak(u);
    };
    // Ưu tiên giọng có sẵn của máy: đọc ngay, không tốn request
    const browserVoice = findBrowserVoice(lang);
    if (browserVoice) {
      speakWithBrowser(browserVoice);
      return;
    }
    try {
      const res = await api.post('/voice/speak', { text, lang: locale === 'en' ? 'en' : 'vi' }, { responseType: 'blob' });
      if (speakIdRef.current !== id || !mountedRef.current) return;
      const url = URL.createObjectURL(res.data);
      const audio = new Audio(url);
      audioRef.current = audio;
      audioUrlRef.current = url;
      audio.onended = done;
      audio.onerror = done;
      await audio.play();
    } catch {
      if (speakIdRef.current !== id || !mountedRef.current) return;
      // Server không đọc được → thử giọng mặc định của trình duyệt
      if (window.speechSynthesis && window.SpeechSynthesisUtterance) speakWithBrowser(null);
      else done();
    }
  }, [lang, locale, stopSpeaking]);

  // Câu trả lời mới của AI sau khi khách hỏi bằng giọng nói → đọc to
  useEffect(() => {
    const prev = msgCountRef.current;
    msgCountRef.current = messages.length;
    if (!awaitingReplyRef.current || messages.length <= prev) return;
    const last = messages[messages.length - 1];
    if (last?.sender !== 'ai') return;
    const fresh = Date.now() - awaitingReplyRef.current < REPLY_WINDOW_MS;
    awaitingReplyRef.current = 0;
    if (fresh && autoSpeak) speak(last.text);
  }, [messages, autoSpeak, speak]);

  // ---------- GỬI CÂU NÓI ----------
  const finish = useCallback((text) => {
    const clean = String(text || '').trim();
    callbacksRef.current.onInterim?.('');
    if (!clean) {
      flashHint(tx.noSpeech);
      return;
    }
    flashHint('');
    awaitingReplyRef.current = Date.now();
    callbacksRef.current.onTranscript?.(clean);
  }, [flashHint, tx.noSpeech]);

  // ---------- GHI ÂM → SERVER NHẬN DẠNG (dự phòng) ----------
  const startRecording = useCallback(async () => {
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setMode('idle');
      flashHint(tx.denied);
      return;
    }
    if (!mountedRef.current) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    const recorder = new MediaRecorder(stream);
    const chunks = [];
    recorder.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
    recorder.onstop = async () => {
      clearTimeout(stopTimerRef.current);
      stream.getTracks().forEach((t) => t.stop());
      recorderRef.current = null;
      if (!mountedRef.current || recorder.cancelled) return;
      setMode('transcribing');
      setHint(tx.transcribing);
      try {
        const wav = await blobToWav16k(new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }));
        const form = new FormData();
        form.append('audio', wav, 'voice.wav');
        form.append('lang', locale === 'en' ? 'en' : 'vi');
        const res = await api.post('/voice/transcribe', form);
        if (mountedRef.current) finish(res.data?.text);
      } catch (err) {
        if (mountedRef.current) flashHint(err.response?.data?.message || tx.failed);
      } finally {
        if (mountedRef.current) setMode('idle');
      }
    };
    recorderRef.current = recorder;
    recorder.start();
    setMode('recording');
    setHint(tx.recording);
    stopTimerRef.current = setTimeout(() => {
      if (recorder.state === 'recording') recorder.stop();
    }, MAX_RECORD_MS);
  }, [finish, flashHint, locale, tx]);

  // ---------- NHẬN DẠNG NGAY TRÊN TRÌNH DUYỆT ----------
  const startRecognition = useCallback(() => {
    const rec = new SpeechRecognitionImpl();
    rec.lang = lang;
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    let finalText = '';
    let failed = false;

    rec.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finalText += r[0].transcript;
        else interim += r[0].transcript;
      }
      callbacksRef.current.onInterim?.(`${finalText}${interim}`.trim());
    };
    rec.onerror = (e) => {
      failed = true;
      if (!mountedRef.current) return;
      // Dịch vụ nhận dạng của trình duyệt không dùng được (Brave, Safari tắt Siri...) → chuyển sang ghi âm
      if ((e.error === 'network' || e.error === 'service-not-allowed') && canRecord) {
        startRecording();
      } else if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        flashHint(tx.denied);
      } else if (e.error === 'no-speech') {
        flashHint(tx.noSpeech);
      } else if (e.error !== 'aborted') {
        flashHint(tx.failed);
      }
    };
    rec.onend = () => {
      recognitionRef.current = null;
      if (!mountedRef.current) return;
      setMode((m) => (m === 'listening' ? 'idle' : m));
      if (failed) callbacksRef.current.onInterim?.('');
      else finish(finalText);
    };

    recognitionRef.current = rec;
    setMode('listening');
    setHint(tx.listening);
    try {
      rec.start();
    } catch {
      recognitionRef.current = null;
      setMode('idle');
      flashHint(tx.failed);
    }
  }, [canRecord, finish, flashHint, lang, startRecording, tx]);

  const handleMicClick = () => {
    if (mode === 'listening') { recognitionRef.current?.stop(); return; }
    if (mode === 'recording') { recorderRef.current?.stop(); return; }
    if (mode !== 'idle' || disabled) return;
    stopSpeaking();
    if (SpeechRecognitionImpl) startRecognition();
    else startRecording();
  };

  const toggleAutoSpeak = () => {
    if (speaking) { stopSpeaking(); return; }
    setAutoSpeak((v) => {
      localStorage.setItem(AUTO_SPEAK_KEY, v ? '0' : '1');
      return !v;
    });
  };

  // Chrome nạp danh sách giọng đọc bất đồng bộ — gọi trước để lần đọc đầu đã có giọng
  useEffect(() => {
    if (!window.speechSynthesis) return undefined;
    const load = () => window.speechSynthesis.getVoices();
    load();
    window.speechSynthesis.addEventListener?.('voiceschanged', load);
    return () => window.speechSynthesis.removeEventListener?.('voiceschanged', load);
  }, []);

  // Đóng khung chat → dừng nghe / ghi âm / đọc
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimeout(stopTimerRef.current);
      clearTimeout(hintTimerRef.current);
      recognitionRef.current?.abort();
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        recorder.cancelled = true;
        recorder.stop();
      }
      stopSpeaking();
    };
  }, [stopSpeaking]);

  if (!supported) return null;

  const active = mode === 'listening' || mode === 'recording';
  return (
    <div className="relative flex items-center gap-1 shrink-0">
      {hint && (
        <div className="absolute bottom-full left-0 mb-2 z-20 whitespace-nowrap text-[11px] font-bold text-gray-700 bg-white border border-orange-100 shadow-lg rounded-xl px-3 py-1.5" role="status">
          {hint}
        </div>
      )}
      <button
        type="button"
        onClick={handleMicClick}
        disabled={(disabled && !active) || mode === 'transcribing'}
        aria-label={active ? tx.stop : tx.mic}
        title={active ? tx.stop : tx.mic}
        className={`relative w-11 h-11 rounded-full flex items-center justify-center transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
          active
            ? 'bg-red-500 text-white shadow-lg shadow-red-200'
            : 'bg-orange-50 text-[#F27124] border border-orange-100 hover:bg-orange-100'
        }`}
      >
        {active && <span className="absolute inset-0 rounded-full bg-red-400 animate-ping opacity-40" />}
        {mode === 'transcribing'
          ? <Loader2 size={18} className="animate-spin" />
          : active ? <Square size={14} className="relative fill-white" /> : <Mic size={19} />}
      </button>
      <button
        type="button"
        onClick={toggleAutoSpeak}
        aria-label={speaking ? tx.stopSpeaking : autoSpeak ? tx.speakOn : tx.speakOff}
        title={speaking ? tx.stopSpeaking : autoSpeak ? tx.speakOn : tx.speakOff}
        className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors ${
          speaking ? 'text-[#F27124] bg-orange-100 animate-pulse' : autoSpeak ? 'text-[#F27124] hover:bg-orange-50' : 'text-gray-400 hover:bg-gray-50'
        }`}
      >
        {autoSpeak || speaking ? <Volume2 size={16} /> : <VolumeX size={16} />}
      </button>
    </div>
  );
};

export default VoiceChatControls;
