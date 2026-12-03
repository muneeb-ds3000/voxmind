export type ResizeHandlePos =
  | 'top-left'
  | 'top'
  | 'top-right'
  | 'left'
  | 'right'
  | 'bottom-left'
  | 'bottom'
  | 'bottom-right';

export const RESIZE_HANDLE_POSITIONS: readonly ResizeHandlePos[] = [
  'top-left',
  'top',
  'top-right',
  'left',
  'right',
  'bottom-left',
  'bottom',
  'bottom-right',
] as const;

function handleSigns(handle: ResizeHandlePos): { sx: -1 | 0 | 1; sy: -1 | 0 | 1 } {
  const sx: -1 | 0 | 1 = handle.includes('left') ? -1 : handle.includes('right') ? 1 : 0;
  const sy: -1 | 0 | 1 = handle.includes('top') ? -1 : handle.includes('bottom') ? 1 : 0;
  return { sx, sy };
}

/**
 * Compute new `{ x, y, width, height }` when dragging one of 8 handles on a
 * shape rotated around its center by `rotationDeg`, keeping the opposite
 * edge/corner anchored stationary in world flow coordinates.
 */
export function computeRotatedResize(params: {
  x: number;
  y: number;
  width: number;
  height: number;
  rotationDeg: number;
  handle: ResizeHandlePos;
  dxWorld: number;
  dyWorld: number;
  minWidth: number;
  minHeight: number;
  keepAspectRatio?: boolean;
}): { x: number; y: number; width: number; height: number } {
  const {
    x,
    y,
    width,
    height,
    rotationDeg,
    handle,
    dxWorld,
    dyWorld,
    minWidth,
    minHeight,
    keepAspectRatio = false,
  } = params;

  const rad = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  // Rotate world drag vector into the shape's unrotated local frame
  const dLocalX = dxWorld * cos + dyWorld * sin;
  const dLocalY = -dxWorld * sin + dyWorld * cos;

  const { sx, sy } = handleSigns(handle);
  let rawW = Math.max(minWidth, width + sx * dLocalX);
  let rawH = Math.max(minHeight, height + sy * dLocalY);

  if (keepAspectRatio && width > 0 && height > 0) {
    const aspect = width / height;
    if (sx !== 0 && sy !== 0) {
      const scaleW = rawW / width;
      const scaleH = rawH / height;
      if (Math.abs(scaleW - 1) >= Math.abs(scaleH - 1)) {
        rawH = Math.max(minHeight, rawW / aspect);
        rawW = Math.max(minWidth, rawH * aspect);
      } else {
        rawW = Math.max(minWidth, rawH * aspect);
        rawH = Math.max(minHeight, rawW / aspect);
      }
    } else if (sx !== 0) {
      rawH = Math.max(minHeight, rawW / aspect);
      rawW = Math.max(minWidth, rawH * aspect);
    } else if (sy !== 0) {
      rawW = Math.max(minWidth, rawH * aspect);
      rawH = Math.max(minHeight, rawW / aspect);
    }
  }

  const actualDw = rawW - width;
  const actualDh = rawH - height;

  // Shift center in local coordinates so opposite edge/corner remains pinned
  const localShiftX = (sx * actualDw) / 2;
  const localShiftY = (sy * actualDh) / 2;

  // Transform center shift back to world flow coordinates
  const wcDx = localShiftX * cos - localShiftY * sin;
  const wcDy = localShiftX * sin + localShiftY * cos;

  const origCx = x + width / 2;
  const origCy = y + height / 2;
  const newCx = origCx + wcDx;
  const newCy = origCy + wcDy;

  const r1 = (n: number) => Math.round(n * 10) / 10;
  return {
    x: r1(newCx - rawW / 2),
    y: r1(newCy - rawH / 2),
    width: r1(rawW),
    height: r1(rawH),
  };
}

const BASE_HANDLE_ANGLE_DEG: Record<ResizeHandlePos, number> = {
  right: 0,
  'bottom-right': 45,
  bottom: 90,
  'bottom-left': 135,
  left: 180,
  'top-left': 225,
  top: 270,
  'top-right': 315,
};

/** CSS resize cursor aligned to the visual handle direction after shape rotation. */
export function rotatedCursorForHandle(
  handle: ResizeHandlePos,
  rotationDeg: number,
): 'ew-resize' | 'nwse-resize' | 'ns-resize' | 'nesw-resize' {
  const total = (((BASE_HANDLE_ANGLE_DEG[handle] + rotationDeg) % 180) + 180) % 180;
  const sector = Math.round(total / 45) % 4;
  switch (sector) {
    case 0:
      return 'ew-resize';
    case 1:
      return 'nwse-resize';
    case 2:
      return 'ns-resize';
    case 3:
    default:
      return 'nesw-resize';
  }
}
