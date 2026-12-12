import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

// qlmanage registers with the window server asynchronously. Activate only
// the process we launched, without scripting Finder or requesting accessibility.
const activatePreview = `
ObjC.import("AppKit");
function run(argv){
  const pid = Number(argv[0]);
  for(let attempt=0; attempt<30; attempt++){
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.08));
    const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
    if(!app||app.isNil())continue;
    if(!app.finishedLaunching)continue;
    if(app.terminated) return "closed";
    if(app.active && $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier === pid) return "active";
    app.activateWithOptions($.NSApplicationActivateAllWindows | $.NSApplicationActivateIgnoringOtherApps);
  }
  return "inactive";
}`;

export async function activateQuickLook(pid: number, signal: AbortSignal) {
  const { stdout } = await promisify(execFile)(
    "/usr/bin/osascript",
    ["-l", "JavaScript", "-e", activatePreview, String(pid)],
    { signal, timeout: 4000, maxBuffer: 4096 },
  );
  return stdout.trim();
}

export async function previewImages(paths: string[]) {
  const child = spawn("/usr/bin/qlmanage", ["-p", ...paths], {
    stdio: "ignore",
  });
  await new Promise<void>((resolve, reject) => {
    child.once("error", () => reject(Error("Could not open Quick Look.")));
    child.once("spawn", resolve);
  });
  const controller = new AbortController();
  child.once("exit", () => controller.abort());
  if (child.exitCode !== null || !child.pid) return;
  try {
    const result = await activateQuickLook(child.pid, controller.signal);
    if (result === "inactive") throw Error("Preview inactive.");
  } catch {
    if (!controller.signal.aborted)
      throw Error("Could not bring Quick Look to the front.");
  }
}
