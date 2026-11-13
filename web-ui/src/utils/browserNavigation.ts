// Full-page navigation to another site or to the gateway (an OAuth redirect), as opposed to a
// client-side route change. A separate module so tests can replace it: jsdom cannot navigate.
export function goTo(url: string): void {
  window.location.assign(url);
}
