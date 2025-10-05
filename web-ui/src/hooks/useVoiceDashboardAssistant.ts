import { useCallback, useEffect, useRef } from 'react';

import { dashboardApi } from '../services/dashboardApi';

type IntentSummary = {
  id: string;
  intent?: string;
};

type VoiceAssistantOptions = {
  enabled: boolean;
  summaryLoading: boolean;
  narrateSummary: () => Promise<void>;
  narrateIntent: (intentId: string) => Promise<void>;
  getAllIntents: () => IntentSummary[];
  stopNarration: () => void;
  playAudioFromBase64: (audioBase64: string) => Promise<void>;
};

const YES_PHRASES = [
  'yes',
  'yeah',
  'sure',
  'please do',
  'go ahead',
  'absolutely',
];

const NO_PHRASES = ['no', 'not now', "don't", 'maybe later'];

const SUMMARY_KEYWORDS = ['summary', 'what happened', 'catch me up'];

const STOP_KEYWORDS = ['stop', 'cancel', 'pause', 'quiet'];

export const useVoiceDashboardAssistant = ({
  enabled,
  summaryLoading,
  narrateSummary,
  narrateIntent,
  getAllIntents,
  stopNarration,
  playAudioFromBase64,
}: VoiceAssistantOptions) => {
  const awaitingSummaryRef = useRef(false);
  const pendingSummaryNarrationRef = useRef(false);
  const recognitionRef = useRef<any>(null);
  const listeningRef = useRef(false);
  const sessionStartedRef = useRef(false);
  const handleTranscriptRef = useRef<(transcript: string) => void>(() => {});

  const stopRecognition = useCallback(() => {
    const recognition = recognitionRef.current;
    listeningRef.current = false;
    if (!recognition) {
      return;
    }

    try {
      recognition.stop();
    } catch (error) {
      console.error('Speech recognition stop failed', error);
    }
  }, []);

  const speakText = useCallback(
    async (message: string) => {
      const trimmed = (message || '').trim();
      if (!trimmed) {
        return;
      }

      try {
        stopNarration();
        const response = await dashboardApi.speak(trimmed);
        if (response?.audio_base64) {
          await playAudioFromBase64(response.audio_base64);
        }
      } catch (error) {
        console.error('Failed to synthesize ElevenLabs narration', error);
      }
    },
    [playAudioFromBase64, stopNarration],
  );

  const handleTranscript = useCallback(
    (transcript: string) => {
      const normalized = transcript.toLowerCase();

      if (STOP_KEYWORDS.some((keyword) => normalized.includes(keyword))) {
        pendingSummaryNarrationRef.current = false;
        awaitingSummaryRef.current = false;
        stopNarration();
        return;
      }

      const wantsSummary =
        YES_PHRASES.some((phrase) => normalized === phrase || normalized.includes(phrase)) ||
        SUMMARY_KEYWORDS.some((keyword) => normalized.includes(keyword));

      const declineSummary = NO_PHRASES.some(
        (phrase) => normalized === phrase || normalized.includes(phrase),
      );

      if (awaitingSummaryRef.current && wantsSummary) {
        awaitingSummaryRef.current = false;
        if (summaryLoading) {
          pendingSummaryNarrationRef.current = true;
          void speakText('Alright, give me a moment to review the latest activity.');
        } else {
          pendingSummaryNarrationRef.current = false;
          void narrateSummary();
        }
        return;
      }

      if (awaitingSummaryRef.current && declineSummary) {
        awaitingSummaryRef.current = false;
        pendingSummaryNarrationRef.current = false;
        void speakText('Okay, just let me know if you would like a summary later.');
        return;
      }

      if (!awaitingSummaryRef.current && wantsSummary) {
        if (summaryLoading) {
          pendingSummaryNarrationRef.current = true;
          void speakText('Give me just a moment to prepare the latest summary.');
        } else {
          pendingSummaryNarrationRef.current = false;
          void narrateSummary();
        }
        return;
      }

      if (normalized.includes('explain')) {
        const intents = getAllIntents();
        const matchedIntent = intents.find((intent) => {
          if (!intent.intent) {
            return false;
          }
          return normalized.includes(intent.intent.toLowerCase());
        });

        if (matchedIntent) {
          pendingSummaryNarrationRef.current = false;
          awaitingSummaryRef.current = false;
          void narrateIntent(matchedIntent.id);
        } else if (intents.length > 0) {
          void speakText(
            "I couldn't find that intent. Try mentioning it the same way it's shown on the dashboard.",
          );
        }
      }
    },
    [getAllIntents, narrateIntent, narrateSummary, speakText, summaryLoading, stopNarration],
  );

  useEffect(() => {
    handleTranscriptRef.current = handleTranscript;
  }, [handleTranscript]);

  const startRecognition = useCallback(() => {
    const recognition = recognitionRef.current;
    if (!recognition || listeningRef.current) {
      return;
    }

    listeningRef.current = true;

    try {
      recognition.start();
    } catch (error) {
      listeningRef.current = false;
      console.error('Speech recognition start failed', error);
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      if (recognitionRef.current) {
        stopRecognition();
      }
      stopNarration();
      sessionStartedRef.current = false;
      awaitingSummaryRef.current = false;
      pendingSummaryNarrationRef.current = false;
      return;
    }

    if (sessionStartedRef.current) {
      return;
    }

    const SpeechRecognitionCtor =
      typeof window !== 'undefined'
        ? ((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition)
        : null;

    if (!SpeechRecognitionCtor) {
      console.warn('Speech recognition is not supported in this browser.');
      return;
    }

    const recognition = new SpeechRecognitionCtor();
    recognition.lang = 'en-US';
    recognition.continuous = true;
    recognition.interimResults = false;

    recognition.onresult = (event: any) => {
      const lastResult = event.results?.[event.results.length - 1];
      if (!lastResult || !lastResult.isFinal) {
        return;
      }

      const transcript = (lastResult[0]?.transcript || '').trim();
      if (transcript) {
        handleTranscriptRef.current(transcript);
      }
    };

    recognition.onerror = (event: any) => {
      console.error('Speech recognition error', event);
    };

    recognition.onend = () => {
      if (listeningRef.current) {
        try {
          recognition.start();
        } catch (error) {
          console.error('Speech recognition restart failed', error);
        }
      }
    };

    recognitionRef.current = recognition;
    sessionStartedRef.current = true;

    const startVoiceFlow = async () => {
      await speakText(
        'Welcome back, Conduit admin. Would you like to hear what your agents did while you were away?',
      );
      awaitingSummaryRef.current = true;
      startRecognition();
    };

    void startVoiceFlow();

    return () => {
      sessionStartedRef.current = false;
      awaitingSummaryRef.current = false;
      pendingSummaryNarrationRef.current = false;
      stopRecognition();
      recognitionRef.current = null;
    };
  }, [enabled, speakText, startRecognition, stopRecognition, stopNarration]);

  useEffect(() => {
    if (!summaryLoading && pendingSummaryNarrationRef.current) {
      pendingSummaryNarrationRef.current = false;
      void narrateSummary();
    }
  }, [summaryLoading, narrateSummary]);
};

export default useVoiceDashboardAssistant;
