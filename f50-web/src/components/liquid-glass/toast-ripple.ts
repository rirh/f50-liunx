export function playToastRipple(card: HTMLElement) {
  if (document.hidden || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return;
  }

  const toast = card.closest<HTMLElement>("[data-sonner-toast]");
  const region = toast?.closest("[data-sonner-toaster]");
  if (!toast || !region) return;

  let active = true;
  let stop: (() => void) | null = null;

  void import("./glass-gather")
    .then(({ gatherPage }) => {
      if (
        !active ||
        !card.isConnected ||
        !toast.matches('[data-front="true"][data-visible="true"][data-removed="false"]')
      ) {
        return;
      }

      const { left, width } = card.getBoundingClientRect();
      const { top, bottom } = region.getBoundingClientRect();
      const halfHeight = card.offsetHeight / 2;
      const y = toast.dataset.yPosition === "bottom" ? bottom - halfHeight : top + halfHeight;

      stop = gatherPage(
        { x: left + width / 2, y },
        { skip: (element) => element.hasAttribute("data-sonner-toaster"), haze: 40 },
      );
    })
    .catch(() => {});

  return () => {
    active = false;
    stop?.();
  };
}
