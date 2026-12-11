import { useEffect, useRef } from "react";
import type { Mode } from "./core/model";
import { PracticeClock } from "./core/practice-time";
import { report, store } from "./runtime";

export function usePracticeTime(mode: Mode, onSaved?: () => void) {
  const session = useRef<
    | {
        clock: PracticeClock;
        flush: () => Promise<void>;
      }
    | undefined
  >(undefined);
  useEffect(() => {
    const clock = new PracticeClock();
    let writes = Promise.resolve();

    function flush() {
      writes = writes.then(async () => {
        const days = clock.take();
        if (!days.size) return;
        try {
          await store.addPracticeTime(mode, days);
        } catch (error) {
          clock.restore(days);
          await report(error).catch(() => {});
          return;
        }
        onSaved?.();
      });
      return writes;
    }

    session.current = { clock, flush };
    const timer = setInterval(() => void flush(), 30_000);
    return () => {
      clearInterval(timer);
      session.current = undefined;
      void flush();
    };
  }, [mode, onSaved]);

  return {
    record: () => session.current?.clock.record(),
    pause: () => session.current?.clock.pause(),
    flush: () => session.current?.flush(),
  };
}
