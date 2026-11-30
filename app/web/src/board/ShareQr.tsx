// The QR code under Copy link in the Share dialog (M3d-47, H-02), while General access is "Anyone with the link", so
// a room can join from their phones during the class demo. Chrome's "Create QR code" dialog shows the page's code
// with Download under it, and Kahoot's join screen shows a large code that a room scans (both from memory); this
// takes Chrome's order and its one Download button. The code is black on white with its quiet zone, whatever the
// theme, because a phone reads dark modules on a light ground. The drawing stays out of screen replays, as typed
// text does (M-08), and the PNG is saved through a link that is never put on the page, so analytics never
// records its address.

import { useMemo } from "react";
import type { CSSProperties } from "react";
import { Icon } from "../icons.tsx";
import { PNG_MODULE_PX, QR_QUIET, qrModulePx, qrModules, qrPath, qrSpan } from "./qr.ts";

/** The name Download saves the picture under. */
const FILE = "steelman-qr-code.png";

export function ShareQr({ link, announce }: { link: string; announce(status: string): void }) {
  const modules = useMemo(() => qrModules(link), [link]);
  const span = qrSpan(modules);
  const px = span * qrModulePx(modules);

  const download = () => {
    savePng(modules)
      .then(() => announce(`Your browser saved ${FILE}.`))
      .catch(() => announce("Steelman couldn’t download the QR code. Try again."));
  };

  return (
    <div className="sm-share-qr">
      <svg
        className="ph-no-capture"
        role="img"
        aria-label="QR code for this steelman’s link"
        width={px}
        height={px}
        viewBox={`0 0 ${span} ${span}`}
        shapeRendering="crispEdges"
        data-modules={modules.length}
        style={{ "--sm-qr-px": `${px}px` } as CSSProperties}
      >
        <rect width={span} height={span} fill="#fff" />
        <path d={qrPath(modules)} fill="#000" />
      </svg>
      <button type="button" className="sm-button cursor-interaction" onClick={download}>
        <Icon name="download" size={14} />
        Download
      </button>
    </div>
  );
}

/** Draws the modules on a canvas, white first, and saves it as a PNG, as Download your data saves its file (api.ts). */
function savePng(modules: boolean[][]): Promise<void> {
  return new Promise((resolve, reject) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = qrSpan(modules) * PNG_MODULE_PX;
    const context = canvas.getContext("2d");
    if (!context) return reject(new Error("No canvas"));
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#000";
    for (const [row, cells] of modules.entries()) {
      for (const [col, dark] of cells.entries()) {
        if (dark) context.fillRect((col + QR_QUIET) * PNG_MODULE_PX, (row + QR_QUIET) * PNG_MODULE_PX, PNG_MODULE_PX, PNG_MODULE_PX);
      }
    }
    canvas.toBlob((blob) => {
      if (!blob) return reject(new Error("No PNG"));
      const save = document.createElement("a");
      save.href = URL.createObjectURL(blob);
      save.download = FILE;
      save.click();
      setTimeout(() => URL.revokeObjectURL(save.href), 2_000);
      resolve();
    }, "image/png");
  });
}
