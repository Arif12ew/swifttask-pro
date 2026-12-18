export type VoiceLang = 'bn-BD' | 'en-US';

export interface ParsedVoiceStep {
  actionType:
    | 'navigation'
    | 'search'
    | 'scroll'
    | 'text_entry'
    | 'element_recognition'
    | 'completion_verification';
  suggestedSelector: string;
}

/**
 * Deterministic zero-API-key parser mapping spoken Bengali or English training instructions
 * into universal automation action types and selectors.
 */
export function parseSpokenInstructionToStep(transcript: string): ParsedVoiceStep {
  const lower = transcript.toLowerCase();

  if (
    lower.includes('search') ||
    lower.includes('find') ||
    transcript.includes('সার্চ') ||
    transcript.includes('খুঁজ')
  ) {
    return { actionType: 'search', suggestedSelector: 'accessibility:search_bar' };
  }

  if (
    lower.includes('scroll') ||
    lower.includes('swipe') ||
    transcript.includes('স্ক্রল') ||
    transcript.includes('নিচে যাও') ||
    transcript.includes('উপরে যাও')
  ) {
    return { actionType: 'scroll', suggestedSelector: 'accessibility:feed_scroll_container' };
  }

  if (
    lower.includes('type') ||
    lower.includes('write') ||
    lower.includes('enter text') ||
    lower.includes('comment') ||
    transcript.includes('লিখ') ||
    transcript.includes('কমেন্ট')
  ) {
    return { actionType: 'text_entry', suggestedSelector: 'accessibility:text_input_field' };
  }

  if (
    lower.includes('verify') ||
    lower.includes('complete') ||
    lower.includes('done') ||
    lower.includes('check') ||
    transcript.includes('ভেরিফাই') ||
    transcript.includes('চেক') ||
    transcript.includes('কমপ্লিট') ||
    transcript.includes('শেষ')
  ) {
    return { actionType: 'completion_verification', suggestedSelector: 'accessibility:completion_badge' };
  }

  if (
    lower.includes('click') ||
    lower.includes('tap') ||
    lower.includes('like') ||
    lower.includes('follow') ||
    lower.includes('subscribe') ||
    lower.includes('button') ||
    transcript.includes('ক্লিক') ||
    transcript.includes('ট্যাপ') ||
    transcript.includes('লাইক') ||
    transcript.includes('ফলো') ||
    transcript.includes('সাবস্ক্রাইব') ||
    transcript.includes('বাটন')
  ) {
    return { actionType: 'element_recognition', suggestedSelector: 'accessibility:primary_action_button' };
  }

  return { actionType: 'navigation', suggestedSelector: 'accessibility:target_screen_view' };
}

function formatSpeechError(errCode: string | undefined, lang: VoiceLang): string {
  const isBn = lang === 'bn-BD';
  switch (errCode) {
    case 'not-allowed':
    case 'service-not-allowed':
      return isBn
        ? 'মাইক্রোফোন অনুমতি বা ব্রাউজার ভয়েস সার্ভিস বন্ধ আছে। ব্রাউজারে Mic Allow করুন অথবা নিচে লিখে/কুইক-বাটনে প্রশ্ন পাঠান।'
        : 'Microphone permission or browser speech service is blocked. Allow microphone access or type your message below.';
    case 'audio-capture':
      return isBn
        ? 'ফোন বা ব্রাউজারে মাইক্রোফোন ডিভাইস পাওয়া যায়নি। অন্য অ্যাপে মাইক্রোফোন ব্যবহার হচ্ছে কি না দেখুন বা টাইপ করুন।'
        : 'No active microphone input detected. Check device mic permissions or type your question.';
    case 'no-speech':
      return isBn
        ? 'কোনো কথা শোনা যায়নি (No speech detected)। মাইকের কাছে স্পষ্টভাবে বলুন অথবা নিচে লিখে পাঠান।'
        : 'No speech was detected. Try speaking closer to the mic or type below.';
    case 'network':
      return isBn
        ? 'ব্রাউজার ভয়েস রিকগনিশন সার্ভারে সংযোগ পাচ্ছে না (Network error)। কথা না ধরলে নিচে লিখে সরাসরি প্রশ্ন করুন।'
        : 'Browser speech recognition service network error. Type your message directly below.';
    default:
      return isBn
        ? `ভয়েস ইনপুট চালু করা যায়নি (${errCode || 'unsupported'})। নিচে লিখে বা কুইক-বাটন চেপে সরাসরি কথা বলুন।`
        : `Voice input unavailable (${errCode || 'unsupported'}). You can type or tap a quick prompt below.`;
  }
}

export function startBrowserSpeechRecognition(
  lang: VoiceLang,
  handlers: {
    onResult: (transcript: string) => void;
    onError: (msg: string) => void;
    onEnd: () => void;
  }
): (() => void) | null {
  const SpeechRec =
    (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
      .SpeechRecognition ||
    (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;

  if (!SpeechRec) {
    handlers.onError(
      lang === 'bn-BD'
        ? 'এই ব্রাউজারে লাইভ ভয়েস ইনপুট সাপোর্ট করছে না। নিচে লিখে প্রশ্ন করলে অ্যাসিস্ট্যান্ট সাথে সাথে উত্তর ও ভয়েস রিপ্লাই দিবে।'
        : 'Live SpeechRecognition is not supported in this browser. Type below and the assistant will reply in text & voice.'
    );
    return null;
  }

  const rec = new (SpeechRec as new () => {
    lang: string;
    interimResults: boolean;
    maxAlternatives: number;
    continuous: boolean;
    onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
    onnomatch: () => void;
    onerror: (e: { error?: string }) => void;
    onend: () => void;
    start: () => void;
    stop: () => void;
    abort: () => void;
  })();

  let gotResult = false;
  let reportedError = false;

  rec.lang = lang;
  rec.interimResults = false;
  rec.maxAlternatives = 1;
  rec.continuous = false;

  rec.onresult = (e) => {
    const transcript = e.results[0]?.[0]?.transcript?.trim() || '';
    if (transcript) {
      gotResult = true;
      handlers.onResult(transcript);
    }
  };
  rec.onnomatch = () => {
    if (!gotResult && !reportedError) {
      reportedError = true;
      handlers.onError(formatSpeechError('no-speech', lang));
    }
  };
  rec.onerror = (e) => {
    if (e?.error === 'aborted') return;
    reportedError = true;
    handlers.onError(formatSpeechError(e?.error, lang));
  };
  rec.onend = () => {
    if (!gotResult && !reportedError) {
      handlers.onError(formatSpeechError('no-speech', lang));
    }
    handlers.onEnd();
  };

  try {
    rec.start();
  } catch (err) {
    reportedError = true;
    const msg = err instanceof Error ? err.message : 'start_failed';
    handlers.onError(formatSpeechError(msg.includes('not-allowed') ? 'not-allowed' : msg, lang));
    handlers.onEnd();
    return null;
  }

  return () => {
    try {
      rec.stop();
    } catch {
      // Ignore already stopped
    }
  };
}

export function isSpeechSynthesisSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
}

/**
 * Unlocks mobile Chrome/Android WebView speechSynthesis synchronously inside a user tap
 * so async API replies spoken a moment later are not silently muted by autoplay rules.
 */
export function primeSpeechSynthesis(): void {
  if (!isSpeechSynthesisSupported()) return;
  try {
    window.speechSynthesis.resume();
    const primer = new SpeechSynthesisUtterance(' ');
    primer.volume = 0;
    window.speechSynthesis.speak(primer);
  } catch {
    // Ignore primer errors
  }
}

export function stopSpeaking(): void {
  if (!isSpeechSynthesisSupported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // Ignore synthesis cancel errors
  }
}

export function speakText(text: string, preferredLang: VoiceLang = 'bn-BD'): boolean {
  if (!text.trim() || !isSpeechSynthesisSupported()) {
    return false;
  }
  try {
    window.speechSynthesis.cancel();
    window.speechSynthesis.resume();
    const utterance = new SpeechSynthesisUtterance(text);
    const hasBengali = /[\u0980-\u09FF]/.test(text);
    const targetLang: VoiceLang = hasBengali ? 'bn-BD' : preferredLang;
    utterance.lang = targetLang;
    utterance.rate = 1.0;
    utterance.volume = 1.0;

    const voices = window.speechSynthesis.getVoices();
    const shortLang = targetLang.split('-')[0].toLowerCase();
    const matchedVoice =
      voices.find((v) => v.lang.toLowerCase() === targetLang.toLowerCase()) ||
      voices.find((v) => v.lang.toLowerCase().startsWith(shortLang));
    if (matchedVoice) {
      utterance.voice = matchedVoice;
    }

    window.speechSynthesis.speak(utterance);
    return true;
  } catch {
    return false;
  }
}

