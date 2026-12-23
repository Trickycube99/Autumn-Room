# Printer Validation Checklist (P0 / P4)

Browser print (`window.print()`) is the launch printing approach (D8). No QZ Tray or native print bridge is required.

Complete this checklist on the **actual Windows till laptop/PC** and **pilot thermal printer** before go-live.

## 1. Hardware & Driver Setup
- [ ] Record printer make and model: `______________________`
- [ ] Record connection type: `[ ] USB` `[ ] LAN / Ethernet` `[ ] Bluetooth`
- [ ] Install official Windows manufacturer driver (not Generic/Text Only unless verified for Unicode `₹`).
- [ ] Set the receipt printer as the **Windows default printer** (or select it once in Chrome/Edge).
- [ ] Print a Windows Test Page from **Control Panel → Devices and Printers** and confirm crisp output and clean tear/cut.

## 2. Paper Width Configuration (58 mm vs 80 mm)
- [ ] Measure physical thermal roll width: `[ ] 58 mm` `[ ] 80 mm`.
- [ ] In Windows **Printer Properties → Preferences / Advanced**, set default paper size to match the roll (`58mm × Receipt` or `80mm × Receipt`, continuous/roll length).
- [ ] In Chrome/Edge print dialog:
  - **Destination:** pilot thermal printer
  - **Margins:** `None`
  - **Scale:** `Default` / `100%` (never "Fit to page")
  - **Headers and footers:** **OFF**
  - **Background graphics:** Optional (OFF is fine; receipt uses crisp monochrome text and borders)

## 3. Calibration Test (`/print/test`)
Open `/print/test` in Chrome/Edge on the Windows till and print:
- [ ] **Alignment:** Left and right border markers (`|---- LEFT EDGE / RIGHT EDGE ----|`) fit cleanly without clipping.
- [ ] **Rupee symbol (`₹`):** Renders as `₹1,23,456.00`, not a box `□` or `?`.
- [ ] **Indian grouping:** Digits group correctly (`1,23,456.00`).
- [ ] **Long item names:** Wrap cleanly onto a second line without cutting off the amount column.
- [ ] **Auto-cut / tear bar:** Cut occurs **below** the `--- CUT HERE ---` footer with no clipped text and no excessive blank feed.

## 4. Real Order Receipt Check (`/print/receipt/[orderId]`)
Test both an **UNPAID** order and a **PAID** order (with WP-10 invoice issued):
- [ ] Business name, address, and GSTIN (if configured) print accurately.
- [ ] Date and time render in **IST 12-hour format**.
- [ ] **UNPAID order** prints `UNPAID` and **no invoice number**.
- [ ] **PAID order** prints `PAID`, recorded payment method(s), and the **WP-10 invoice number**.
- [ ] Tax breakdown by component matches the stored order tax.
- [ ] Customer notice text prints cleanly at the footer.

## 5. Kitchen Ticket Check (`/print/kitchen/[orderId]`)
- [ ] Text is large and legible from arm's length under kitchen lighting.
- [ ] Modifiers and item notes are clearly highlighted.
- [ ] Confirm **zero prices, zero totals, zero customer phone, and zero address** appear on the printed ticket.

## 6. Sign-off
- Verified by: `______________________`
- Date (IST): `______________________`
- Paper width selected for this till: `[ ] 58 mm` `[ ] 80 mm`
- Issues noted / QZ Tray needed post-MVP?: `______________________`
