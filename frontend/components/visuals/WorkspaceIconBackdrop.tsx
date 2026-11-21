/**
 * Static, softly blurred format-icon ambient backdrop for the workspace canvas.
 *
 * Uses deterministic placement across left/right gutters and subtle interior
 * scatter (no timers, shaders, or Math.random()) so background gutters around
 * content feel tactile without distracting from foreground reading surfaces.
 */

export interface WorkspaceBackdropIcon {
  id: string;
  src: string;
  topPct: number;
  left?: string;
  right?: string;
  sizePx: number;
  rotate: number;
  blurPx: number;
  opacity: number;
}

export const WORKSPACE_BACKDROP_ICONS: readonly WorkspaceBackdropIcon[] = [
  // Left gutter (7 asymmetrically staggered icons)
  { id: 'left-pdf-1', src: '/icons/floating/pdf.png', topPct: 7, left: '18px', sizePx: 32, rotate: -16, blurPx: 1.5, opacity: 0.30 },
  { id: 'left-docx-1', src: '/icons/floating/docx.png', topPct: 21, left: '26px', sizePx: 34, rotate: 13, blurPx: 1.7, opacity: 0.27 },
  { id: 'left-ocr-1', src: '/icons/floating/ocr.png', topPct: 35, left: '19px', sizePx: 30, rotate: -9, blurPx: 1.6, opacity: 0.28 },
  { id: 'left-wave-1', src: '/icons/floating/wave.png', topPct: 50, left: '24px', sizePx: 36, rotate: 18, blurPx: 1.9, opacity: 0.25 },
  { id: 'left-pptx-1', src: '/icons/floating/pptx.png', topPct: 64, left: '21px', sizePx: 31, rotate: -22, blurPx: 1.4, opacity: 0.31 },
  { id: 'left-txt-1', src: '/icons/floating/txt.png', topPct: 79, left: '27px', sizePx: 28, rotate: 11, blurPx: 1.8, opacity: 0.26 },
  { id: 'left-speaker-1', src: '/icons/floating/speaker.png', topPct: 93, left: '20px', sizePx: 33, rotate: -13, blurPx: 2.0, opacity: 0.24 },

  // Right gutter (7 offset icons so margins never mirror symmetrically)
  { id: 'right-pptx-1', src: '/icons/floating/pptx.png', topPct: 11, right: '22px', sizePx: 34, rotate: 17, blurPx: 1.5, opacity: 0.29 },
  { id: 'right-speaker-1', src: '/icons/floating/speaker.png', topPct: 25, right: '18px', sizePx: 30, rotate: -14, blurPx: 1.8, opacity: 0.26 },
  { id: 'right-pdf-1', src: '/icons/floating/pdf.png', topPct: 40, right: '27px', sizePx: 35, rotate: 21, blurPx: 1.6, opacity: 0.28 },
  { id: 'right-txt-1', src: '/icons/floating/txt.png', topPct: 54, right: '20px', sizePx: 29, rotate: -18, blurPx: 1.4, opacity: 0.32 },
  { id: 'right-docx-1', src: '/icons/floating/docx.png', topPct: 68, right: '25px', sizePx: 33, rotate: 12, blurPx: 1.9, opacity: 0.25 },
  { id: 'right-wave-1', src: '/icons/floating/wave.png', topPct: 82, right: '19px', sizePx: 36, rotate: -20, blurPx: 1.7, opacity: 0.27 },
  { id: 'right-ocr-1', src: '/icons/floating/ocr.png', topPct: 96, right: '28px', sizePx: 31, rotate: 15, blurPx: 2.0, opacity: 0.24 },

  // Interior canvas scatter (peeking gently between sections & open whitespace)
  { id: 'mid-docx-1', src: '/icons/floating/docx.png', topPct: 8, left: '24%', sizePx: 38, rotate: -19, blurPx: 2.1, opacity: 0.19 },
  { id: 'mid-wave-1', src: '/icons/floating/wave.png', topPct: 15, left: '72%', sizePx: 42, rotate: 14, blurPx: 2.3, opacity: 0.17 },
  { id: 'mid-ocr-1', src: '/icons/floating/ocr.png', topPct: 28, left: '47%', sizePx: 36, rotate: -24, blurPx: 2.0, opacity: 0.18 },
  { id: 'mid-pdf-1', src: '/icons/floating/pdf.png', topPct: 37, left: '84%', sizePx: 40, rotate: 22, blurPx: 1.9, opacity: 0.21 },
  { id: 'mid-txt-1', src: '/icons/floating/txt.png', topPct: 48, left: '16%', sizePx: 35, rotate: 16, blurPx: 2.2, opacity: 0.18 },
  { id: 'mid-pptx-1', src: '/icons/floating/pptx.png', topPct: 58, left: '61%', sizePx: 44, rotate: -15, blurPx: 2.4, opacity: 0.16 },
  { id: 'mid-speaker-1', src: '/icons/floating/speaker.png', topPct: 66, left: '34%', sizePx: 37, rotate: 23, blurPx: 2.0, opacity: 0.20 },
  { id: 'mid-pdf-2', src: '/icons/floating/pdf.png', topPct: 75, left: '79%', sizePx: 39, rotate: -12, blurPx: 1.8, opacity: 0.22 },
  { id: 'mid-docx-2', src: '/icons/floating/docx.png', topPct: 84, left: '19%', sizePx: 45, rotate: 19, blurPx: 2.2, opacity: 0.17 },
  { id: 'mid-ocr-2', src: '/icons/floating/ocr.png', topPct: 90, left: '55%', sizePx: 38, rotate: -25, blurPx: 2.1, opacity: 0.18 },
];

export function WorkspaceIconBackdrop() {
  return (
    <div
      aria-hidden="true"
      className="workspace-icon-backdrop pointer-events-none absolute inset-0 z-0 overflow-hidden select-none"
    >
      {WORKSPACE_BACKDROP_ICONS.map((item) => {
        const isEdgePinned = item.left?.endsWith('px') || item.right !== undefined;
        const transform = isEdgePinned
          ? `translateY(-50%) rotate(${item.rotate}deg)`
          : `translate(-50%, -50%) rotate(${item.rotate}deg)`;

        return (
          <div
            key={item.id}
            style={{
              top: `${item.topPct}%`,
              ...(item.left !== undefined ? { left: item.left } : {}),
              ...(item.right !== undefined ? { right: item.right } : {}),
              width: item.sizePx,
              height: item.sizePx,
              backgroundImage: `url(${item.src})`,
              backgroundSize: 'contain',
              backgroundRepeat: 'no-repeat',
              backgroundPosition: 'center',
              transform,
              filter: `blur(${item.blurPx}px)`,
              opacity: item.opacity,
            }}
            className="absolute"
          />
        );
      })}
    </div>
  );
}
