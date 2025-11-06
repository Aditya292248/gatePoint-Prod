import { useEffect, useState } from 'react';

const clamp = (value) => Math.min(1, Math.max(0, value));

export const useSectionProgress = (sectionId) => {
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    const element = document.getElementById(sectionId);
    if (!element) {
      return () => undefined;
    }

    let frame = null;

    const calculate = () => {
      frame = null;
      const rect = element.getBoundingClientRect();
      const viewport = window.innerHeight;
      const total = rect.height + viewport;
      const distance = viewport - rect.top;
      const next = clamp(total <= 0 ? 0 : distance / total);
      setProgress(next);
    };

    const handle = () => {
      if (frame) {
        return;
      }

      frame = window.requestAnimationFrame(calculate);
    };

    handle();
    window.addEventListener('scroll', handle, { passive: true });
    window.addEventListener('resize', handle);

    return () => {
      if (frame) {
        window.cancelAnimationFrame(frame);
      }
      window.removeEventListener('scroll', handle);
      window.removeEventListener('resize', handle);
    };
  }, [sectionId]);

  return progress;
};

export default useSectionProgress;
