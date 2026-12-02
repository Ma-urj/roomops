// In-process event bus connecting the simulator, alert engine, workflow engine and SSE.
import { EventEmitter } from 'node:events';

export const bus = new EventEmitter();
bus.setMaxListeners(100);

/** Emit without letting a listener exception break the emitter. */
export function emit(type, payload) {
  for (const fn of bus.listeners(type)) {
    try {
      const r = fn(payload);
      if (r && typeof r.catch === 'function') r.catch((e) => console.error(`[bus] ${type} handler failed:`, e));
    } catch (e) {
      console.error(`[bus] ${type} handler failed:`, e);
    }
  }
}
