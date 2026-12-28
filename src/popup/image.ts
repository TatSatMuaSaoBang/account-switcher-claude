/** Shrinks a chosen picture to a small JPEG data URL. `square` crops to the centre (avatars). */
export async function shrink(file: Blob, square: boolean): Promise<string> {
  const img = await createImageBitmap(file);
  const side = Math.min(img.width, img.height);
  const scale = square ? 64 / side : Math.min(1, 1200 / Math.max(img.width, img.height));
  const canvas = document.createElement("canvas");
  canvas.width = square ? 64 : Math.max(1, Math.round(img.width * scale));
  canvas.height = square ? 64 : Math.max(1, Math.round(img.height * scale));
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff"; // JPEG has no transparency
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const w = img.width * scale;
  const h = img.height * scale;
  ctx.drawImage(img, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
  img.close();
  return canvas.toDataURL("image/jpeg", 0.8);
}
