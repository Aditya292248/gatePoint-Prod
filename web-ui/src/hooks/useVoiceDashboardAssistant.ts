import { useCallback, useEffect, useRef, useState } from 'react';

type VoiceAssistantOptions = {
  enabled: boolean;
  onTranscript: (transcript: string) => void | Promise<void>;
};

type VoiceAssistantControls = {
  isListening: boolean;
  startListening: () => void;
  stopListening: () => void;
};

const useVoiceDashboardAssistant = ({ enabled, onTranscript }: VoiceAssistantOptions): VoiceAssistantControls => {
  const recognitionRef = useRef<SpeechRecognition | null>(null);
  const isListeningRef = useRef(false);
  const shouldAutoRestartRef = useRef(true);
  const onTranscriptRef = useRef(onTranscript);
  const enabledRef = useRef(enabled);
  const [isListening, setIsListening] = useState(false);

  useEffect(() => {
    onTranscriptRef.current = onTranscript;
  }, [onTranscript]);

  useEffect(() => {
    enabledRef.current = enabled;
  }, [enabled]);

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
    setIsListening(false);
  }, []);

  const startRecognition = useCallback(() => {
    const recognition = recognitionRef.current;
    if (!recognition || isListeningRef.current) {
      return;
    }

    try {
      recognition.start();
      isListeningRef.current = true;
      setIsListening(true);
    } catch (error) {
      console.error('Failed to start speech recognition', error);
    }
  }, []);

  const stopListening = useCallback(() => {
    shouldAutoRestartRef.current = false;
    stopRecognition();
  }, [stopRecognition]);

  const startListening = useCallback(() => {
    if (!recognitionRef.current) {
      return;
    }

    shouldAutoRestartRef.current = true;
    startRecognition();
  }, [startRecognition]);

  useEffect(() => {
    if (!enabled) {
      shouldAutoRestartRef.current = false;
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
      setIsListening(false);

      if (enabledRef.current && shouldAutoRestartRef.current) {
        try {
          recognition.start();
          isListeningRef.current = true;
          setIsListening(true);
        } catch (error) {
          console.error('Failed to restart speech recognition', error);
        }
      }
    };

    recognitionRef.current = recognition;

    shouldAutoRestartRef.current = true;
    startRecognition();

    return () => {
      recognition.onresult = null;
      recognition.onend = null;
      recognition.onerror = null;
      stopRecognition();
      recognitionRef.current = null;
    };
  }, [enabled, startRecognition, stopRecognition]);

  return {
    isListening,
    startListening,
    stopListening,
  };
};

export default useVoiceDashboardAssistant;
