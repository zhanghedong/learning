import * as Speech from 'expo-speech';
import { Platform } from 'react-native';

/**
 * Cross-platform safe TTS helper.
 * Works around expo-speech@58.0.3 Android bug where passing "en-US" / "zh-CN" to
 * Locale.Builder().setLanguage() throws IllformedLocaleException and falls back to system locale.
 */
export async function speakSafe(text: string, lang: 'zh' | 'en'): Promise<{ ok: boolean; warning?: string }> {
  const clean = text.trim();
  if (!clean) return { ok: false };
  try {
    Speech.stop();
    if (Platform.OS === 'android') {
      const voices = await Speech.getAvailableVoicesAsync().catch(() => []);
      const prefix = lang === 'en' ? 'en' : 'zh';
      const match = voices.find((v) => v.language?.replace('_', '-').toLowerCase().startsWith(prefix));
      Speech.speak(clean, {
        language: prefix,
        voice: match?.identifier,
        rate: lang === 'en' ? 0.9 : 0.92,
      });
      if (!match && voices.length === 0) {
        return { ok: true, warning: '系统未检测到语音包，请在 Android 设置中检查文字转语音引擎' };
      }
      return { ok: true };
    }
    // iOS: do NOT pass unverified voice identifier (SpeechModule.swift throws InvalidVoiceException)
    Speech.speak(clean, {
      language: lang === 'en' ? 'en-US' : 'zh-CN',
      rate: lang === 'en' ? 0.48 : 0.5,
    });
    return { ok: true };
  } catch {
    return { ok: false, warning: '当前设备暂不支持朗读' };
  }
}
