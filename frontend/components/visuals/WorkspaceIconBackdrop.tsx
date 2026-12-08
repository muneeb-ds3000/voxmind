/**
 * Static, uniformly blurred format-icon ambient backdrop for the workspace canvas.
 *
 * Uses a deterministic 2D blue-noise-style scatter across the full viewport width
 * and height (no edge strips, horizontal bands, animations, or Math.random()) so
 * background icons look organically placed with consistent softness everywhere.
 */

export const WORKSPACE_ICON_BLUR_PX = 2.2;
export const WORKSPACE_ICON_OPACITY = 0.22;

export interface WorkspaceBackdropIcon {
  id: string;
  src: string;
  xPct: number;
  yPct: number;
  sizePx: number;
  rotate: number;
  blurPx: number;
  opacity: number;
}

const RAW_BACKDROP_SPECS: ReadonlyArray<{
  id: string;
  src: string;
  xPct: number;
  yPct: number;
  sizePx: number;
  rotate: number;
}> = [
  { id: 'bg-pdf-1', src: '/icons/floating/pdf.png', xPct: 7, yPct: 9, sizePx: 36, rotate: -18 },
  { id: 'bg-docx-1', src: '/icons/floating/docx.png', xPct: 29, yPct: 7, sizePx: 38, rotate: 14 },
  { id: 'bg-wave-1', src: '/icons/floating/wave.png', xPct: 53, yPct: 12, sizePx: 40, rotate: -11 },
  { id: 'bg-pptx-1', src: '/icons/floating/pptx.png', xPct: 74, yPct: 8, sizePx: 34, rotate: 20 },
  { id: 'bg-txt-1', src: '/icons/floating/txt.png', xPct: 92, yPct: 14, sizePx: 32, rotate: -15 },

  { id: 'bg-ocr-1', src: '/icons/floating/ocr.png', xPct: 15, yPct: 24, sizePx: 35, rotate: 17 },
  { id: 'bg-speaker-1', src: '/icons/floating/speaker.png', xPct: 41, yPct: 21, sizePx: 37, rotate: -22 },
  { id: 'bg-pdf-2', src: '/icons/floating/pdf.png', xPct: 64, yPct: 26, sizePx: 39, rotate: 10 },
  { id: 'bg-docx-2', src: '/icons/floating/docx.png', xPct: 87, yPct: 29, sizePx: 36, rotate: -19 },

  { id: 'bg-txt-2', src: '/icons/floating/txt.png', xPct: 6, yPct: 39, sizePx: 33, rotate: 21 },
  { id: 'bg-pptx-2', src: '/icons/floating/pptx.png', xPct: 25, yPct: 42, sizePx: 41, rotate: -13 },
  { id: 'bg-wave-2', src: '/icons/floating/wave.png', xPct: 48, yPct: 36, sizePx: 36, rotate: 16 },
  { id: 'bg-speaker-2', src: '/icons/floating/speaker.png', xPct: 77, yPct: 44, sizePx: 34, rotate: -24 },
  { id: 'bg-ocr-2', src: '/icons/floating/ocr.png', xPct: 94, yPct: 48, sizePx: 38, rotate: 12 },

  { id: 'bg-docx-3', src: '/icons/floating/docx.png', xPct: 12, yPct: 57, sizePx: 40, rotate: -16 },
  { id: 'bg-pdf-3', src: '/icons/floating/pdf.png', xPct: 36, yPct: 54, sizePx: 35, rotate: 23 },
  { id: 'bg-txt-3', src: '/icons/floating/txt.png', xPct: 59, yPct: 61, sizePx: 33, rotate: -9 },
  { id: 'bg-pptx-3', src: '/icons/floating/pptx.png', xPct: 83, yPct: 64, sizePx: 39, rotate: 18 },

  { id: 'bg-speaker-3', src: '/icons/floating/speaker.png', xPct: 8, yPct: 74, sizePx: 34, rotate: 15 },
  { id: 'bg-ocr-3', src: '/icons/floating/ocr.png', xPct: 28, yPct: 77, sizePx: 42, rotate: -20 },
  { id: 'bg-wave-3', src: '/icons/floating/wave.png', xPct: 52, yPct: 73, sizePx: 37, rotate: 11 },
  { id: 'bg-pdf-4', src: '/icons/floating/pdf.png', xPct: 91, yPct: 79, sizePx: 36, rotate: -14 },

  { id: 'bg-pptx-4', src: '/icons/floating/pptx.png', xPct: 17, yPct: 91, sizePx: 38, rotate: 22 },
  { id: 'bg-docx-4', src: '/icons/floating/docx.png', xPct: 43, yPct: 89, sizePx: 35, rotate: -17 },
  { id: 'bg-txt-4', src: '/icons/floating/txt.png', xPct: 69, yPct: 87, sizePx: 34, rotate: 19 },
  { id: 'bg-speaker-4', src: '/icons/floating/speaker.png', xPct: 88, yPct: 93, sizePx: 37, rotate: -21 },
];

export const WORKSPACE_BACKDROP_ICONS: readonly WorkspaceBackdropIcon[] =
  RAW_BACKDROP_SPECS.map((item) => ({
    ...item,
    blurPx: WORKSPACE_ICON_BLUR_PX,
    opacity: WORKSPACE_ICON_OPACITY,
  }));

export function WorkspaceIconBackdrop() {
  return (
    <div
      aria-hidden="true"
      className="workspace-icon-backdrop pointer-events-none fixed inset-x-0 bottom-0 top-14 z-0 overflow-hidden select-none lg:left-60"
    >
      {WORKSPACE_BACKDROP_ICONS.map((item) => (
        <div
          key={item.id}
          style={{
            left: `${item.xPct}%`,
            top: `${item.yPct}%`,
            width: item.sizePx,
            height: item.sizePx,
            backgroundImage: `url(${item.src})`,
            backgroundSize: 'contain',
            backgroundRepeat: 'no-repeat',
            backgroundPosition: 'center',
            transform: `translate(-50%, -50%) rotate(${item.rotate}deg)`,
            filter: `blur(${item.blurPx}px)`,
            opacity: item.opacity,
          }}
          className="absolute"
        />
      ))}
    </div>
  );
}
