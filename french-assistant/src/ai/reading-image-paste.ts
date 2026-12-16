import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  importCollectionImage,
  pixelLimit,
  type ImageQuality,
} from "./reading-image-import";
import { imageLimit } from "./reading-images";

// Raycast's Clipboard.read exposes file paths but not screenshot bytes.
// Request image representations only, never interpret clipboard text as a path.
const script = `
ObjC.import("AppKit");
function run(argv) {
 const board = $.NSPasteboard.generalPasteboard;
 const item = board.pasteboardItems.firstObject;
 if (!item || item.isNil()) return "";
 const url = item.stringForType("public.file-url");
 if (url && !url.isNil()) {
   const file = $.NSURL.URLWithString(url);
   if (file.isFileURL && !ObjC.unwrap(file.host)) return ObjC.unwrap(file.path);
   return "";
 }
 for (const type of ["public.png", "public.jpeg", "org.webmproject.webp", "public.tiff"]) {
   let data = item.dataForType(type);
   if (!data || data.isNil()) continue;
   if (type === "public.tiff") {
     const bitmap = $.NSBitmapImageRep.imageRepWithData(data);
     if (!bitmap || bitmap.isNil() || bitmap.pixelsWide * bitmap.pixelsHigh > ${pixelLimit}) return "";
     data = bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}));
   }
   if (data.length > ${imageLimit}) return "large";
   const path = argv[0] + (type === "public.jpeg" ? ".jpg" : type==="org.webmproject.webp"?".webp":".png");
   if (data.writeToFileAtomically(path, true)) return path;
 }
 return "";
}`;

export async function pastedImage(
  signal: AbortSignal,
  assets: string,
  quality: ImageQuality,
  purpose: "images" | "ocr" = "images",
) {
  const dir = await mkdtemp(join(tmpdir(), "analysis-paste-"));
  try {
    const { stdout } = await promisify(execFile)(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", script, join(dir, "image")],
      { timeout: 10000, signal, maxBuffer: 8192 },
    );
    const path = stdout.replace(/\n$/, "");
    if (path === "large") throw Error("Choose an image up to 16 MiB.");
    if (!path)
      throw Error("Copy a screenshot or a PNG, JPEG or WebP image first.");
    // Automatic OCR must not open arbitrary clipboard file URLs.
    if (purpose === "ocr" && !/\.(?:png|jpe?g|webp)$/i.test(path))
      throw Error("Copy a screenshot or a PNG, JPEG or WebP image first.");
    return await importCollectionImage(
      path,
      signal,
      assets,
      quality,
      purpose === "images",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
