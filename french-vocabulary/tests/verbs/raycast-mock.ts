import { join } from "node:path";

export const environment = { assetsPath: join(process.cwd(), "assets") };

const storage = new Map<string, string>();

export const LocalStorage = {
  async getItem(key: string) {
    return storage.get(key);
  },
  async setItem(key: string, value: string) {
    storage.set(key, value);
  },
};

let selection: string | undefined;
let clipboard: string | undefined;
let reads = 0;

export function configureLaunch(selected?: string, copied?: string) {
  selection = selected;
  clipboard = copied;
  reads = 0;
}
export function clipboardReadCount() {
  return reads;
}
export async function getSelectedText() {
  if (!selection) throw Error("No selection");
  return selection;
}
export const Clipboard = {
  async readText() {
    reads++;
    return clipboard;
  },
};
