/** Smoothly scrolls to the element with this id, leaving room for the sticky header. */
export const scrollToSection = (event: { preventDefault?: () => void } | null, id: string) => {
  event?.preventDefault?.();

  const element = document.getElementById(id);
  if (!element) {
    return;
  }

  const navOffset = 72; // the sticky header's height plus a little air
  const elementTop = element.getBoundingClientRect().top + window.scrollY;
  const targetPosition = Math.max(elementTop - navOffset, 0);
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

  window.scrollTo({ top: targetPosition, behavior: reduced ? 'auto' : 'smooth' });
};
