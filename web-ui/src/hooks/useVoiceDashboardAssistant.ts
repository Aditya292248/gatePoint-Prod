import { useCallback, useEffect, useRef } from 'react';

type VoiceAssistantOptions = {
  enabled: boolean;
  onTranscript: (transcript: string) => void | Promise<void>;
};

const useVoiceDashboardAssistant = ({ enabled, onTranscript }: VoiceAssistantOptions) => {
  const recognitionRef = useRef<SpeechRecognition | null>(null);
  const isListeningRef = useRef(false);
  const onTranscriptRef = useRef(onTranscript);

  useEffect(() => {
    onTranscriptRef.current = onTranscript;
  }, [onTranscript]);

  const stopRecognition = useCallback(() => {
    const recognition = recognitionRef.current;
    if (!recognition) {
      return;
    }

    try {
      recognition.stop();
    } catch (error) {
      console.error('Failed to stop speech recognition', error);
    }
    isListeningRef.current = false;
  }, []);

  useEffect(() => {
    if (!enabled) {
      stopRecognition();
      recognitionRef.current = null;
      return;
    }

    const SpeechRecognitionCtor: typeof SpeechRecognition | undefined =
      typeof window !== 'undefined'
        ? (window.SpeechRecognition || (window as any).webkitSpeechRecognition)
        : undefined;

    if (!SpeechRecognitionCtor) {
      console.warn('Speech recognition is not supported in this browser.');
      return;
    }

    const recognition = new SpeechRecognitionCtor();
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.lang = 'en-US';

    recognition.onresult = (event: SpeechRecognitionEvent) => {
      const { results } = event;
      if (!results || results.length === 0) {
        return;
      }

      const transcript = Array.from(results)
        .map((result) => result[0]?.transcript ?? '')
        .join(' ')
        .trim();

      if (transcript.length > 0) {
        void onTranscriptRef.current(transcript);
      }
    };

    recognition.onerror = (event: SpeechRecognitionErrorEvent) => {
      console.error('Speech recognition error', event.error);
    };

    recognition.onend = () => {
      isListeningRef.current = false;
      if (enabled) {
        try {
          recognition.start();
          isListeningRef.current = true;
        } catch (error) {
          console.error('Failed to restart speech recognition', error);
        }
      }
    };

    recognitionRef.current = recognition;

    try {
      recognition.start();
      isListeningRef.current = true;
    } catch (error) {
      console.error('Failed to start speech recognition', error);
    }

    return () => {
      recognition.onresult = null;
      recognition.onend = null;
      recognition.onerror = null;
      stopRecognition();
      recognitionRef.current = null;
    };
  }, [enabled, stopRecognition]);
};

export default useVoiceDashboardAssistant;
