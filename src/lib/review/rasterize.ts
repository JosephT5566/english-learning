export async function snapshotFace(
  el: HTMLElement,
): Promise<HTMLCanvasElement> {
  const width = el.offsetWidth;
  const height = el.offsetHeight;
  if (!width || !height) throw new Error("The review card has no visible area");

  const scrollTop = el.scrollTop;
  const { toCanvas } = await import("html-to-image");
  return toCanvas(el, {
    width,
    height,
    pixelRatio: Math.min(2, window.devicePixelRatio || 1),
    skipFonts: true,
    // The SVG clips the shifted clone to the visible area of the scrolled face.
    ...(scrollTop && {
      backgroundColor: getComputedStyle(el).backgroundColor,
      style: { overflow: "visible", top: `${-scrollTop}px`, bottom: "auto" },
    }),
  });
}
