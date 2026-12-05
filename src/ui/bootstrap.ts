/**
 * The engine-side service assembly lives in `agent/host.ts` so the TUI, the
 * CLI, and headless runs share one construction path. This module keeps the
 * historical import path used by the controller.
 */
export { createServices } from '../agent/host.js';
export type { ServiceOptions, Services } from '../agent/host.js';
