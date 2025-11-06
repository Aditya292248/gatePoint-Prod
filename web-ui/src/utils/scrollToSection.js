export const scrollToSection = (event, id) => {
  if (event?.preventDefault) {
    event.preventDefault();
  }

  const element = document.getElementById(id);
  if (!element) {
    return;
  }

  const navOffset = 96; // account for sticky navbar height and padding
  const elementTop = element.getBoundingClientRect().top + window.scrollY;
  const targetPosition = Math.max(elementTop - navOffset, 0);

  window.scrollTo({ top: targetPosition, behavior: 'smooth' });
};
