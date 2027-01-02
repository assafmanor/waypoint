// A picture drawn again as a JPEG, on the phone. The avatar needs a square of one size, and a
// confirmation needs a type the reading service takes (ADR-0247).

const ENCODE_QUALITY = 0.9;

export interface DrawnArea {
  /** The part of the picture to copy. */
  from: { x: number; y: number; width: number; height: number };
  to: { width: number; height: number };
}

/** Throws when the file is not a picture this browser can open. */
export async function toJpeg(
  file: Blob,
  area: (width: number, height: number) => DrawnArea,
  quality = ENCODE_QUALITY,
): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  try {
    const { from, to } = area(bitmap.width, bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = to.width;
    canvas.height = to.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('image: no 2d context');
    ctx.drawImage(
      bitmap, from.x, from.y, from.width, from.height, 0, 0, to.width, to.height,
    ); // prettier-ignore

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', quality),
    );
    if (!blob) throw new Error('image: encode failed');
    return blob;
  } finally {
    // Free the decoded bitmap explicitly: a 12 MP decode is tens of MB, and on a phone waiting
    // for GC to notice is how a picker that works once fails the third time.
    bitmap.close();
  }
}

/** The whole picture, no larger than `edge` on its long side. */
export const wholeImage =
  (edge: number) =>
  (width: number, height: number): DrawnArea => {
    const scale = Math.min(1, edge / Math.max(width, height));
    return {
      from: { x: 0, y: 0, width, height },
      to: { width: Math.round(width * scale), height: Math.round(height * scale) },
    };
  };
