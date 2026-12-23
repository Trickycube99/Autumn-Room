export const PRINT_WIDTH_STORAGE_KEY = "autumn-room-print-width-v1";

export type ReceiptPaperWidth = "58mm" | "80mm";

export function normalizePaperWidth(raw: string | null | undefined): ReceiptPaperWidth {
  const cleaned = (raw ?? "").trim().toLowerCase();
  if (cleaned === "58" || cleaned === "58mm") return "58mm";
  if (cleaned === "80" || cleaned === "80mm") return "80mm";
  return "80mm";
}

export function getPaperWidthPx(width: ReceiptPaperWidth): number {
  // Approximate screen preview width at 96 dpi (58mm ≈ 219px, 80mm ≈ 302px)
  return width === "58mm" ? 220 : 302;
}
