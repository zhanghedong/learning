import {
  AudioModule,
  createAudioPlayer,
  RecordingPresets,
  setAudioModeAsync,
  useAudioRecorder,
  type AudioPlayer,
} from 'expo-audio';
import { useCallback, useEffect, useRef, useState } from 'react';

export function useVoiceRecorder() {
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const [recording, setRecording] = useState(false);
  const [recordMs, setRecordMs] = useState(0);
  const [playingId, setPlayingId] = useState<string | null>(null);

  const startTimeRef = useRef<number>(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const playerRef = useRef<AudioPlayer | null>(null);

  const stopPlayback = useCallback(() => {
    if (playerRef.current) {
      try {
        playerRef.current.pause();
        playerRef.current.remove();
      } catch {
        // Ignore
      }
      playerRef.current = null;
    }
    setPlayingId(null);
  }, []);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      stopPlayback();
    };
  }, [stopPlayback]);

  const startRecording = useCallback(async (): Promise<boolean> => {
    stopPlayback();
    const perm = await AudioModule.requestRecordingPermissionsAsync();
    if (!perm.granted) return false;
    await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: true });
    await recorder.prepareToRecordAsync();
    recorder.record();
    startTimeRef.current = Date.now();
    setRecordMs(0);
    setRecording(true);
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = setInterval(() => {
      setRecordMs(Date.now() - startTimeRef.current);
    }, 200);
    return true;
  }, [recorder, stopPlayback]);

  const stopRecording = useCallback(async (): Promise<{ uri: string; durationMs: number } | null> => {
    if (!recording) return null;
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    const durationMs = Math.max(500, Date.now() - startTimeRef.current);
    setRecording(false);
    setRecordMs(0);
    try {
      await recorder.stop();
      await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: false });
      const uri = recorder.uri;
      if (!uri) return null;
      return { uri, durationMs };
    } catch {
      return null;
    }
  }, [recorder, recording]);

  const cancelRecording = useCallback(async () => {
    if (!recording) return;
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setRecording(false);
    setRecordMs(0);
    try {
      await recorder.stop();
      await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: false });
    } catch {
      // Ignore
    }
  }, [recorder, recording]);

  const playAudioFile = useCallback(
    async (messageId: string, fileUri: string) => {
      if (playingId === messageId) {
        stopPlayback();
        return;
      }
      stopPlayback();
      await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: false });
      const player = createAudioPlayer({ uri: fileUri });
      playerRef.current = player;
      setPlayingId(messageId);
      player.addListener('playbackStatusUpdate', (status) => {
        if (status.didJustFinish) {
          stopPlayback();
        }
      });
      player.play();
    },
    [playingId, stopPlayback],
  );

  return {
    recording,
    recordMs,
    playingId,
    startRecording,
    stopRecording,
    cancelRecording,
    playAudioFile,
    stopPlayback,
  };
}
