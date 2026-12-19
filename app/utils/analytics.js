/**
 * Lightweight, privacy-friendly analytics stub.
 * Everything stays in the browser console during development — no third-party
 * trackers or ad networks are contacted.
 */
import { isDev } from '@app/env';

export const logPageView = () => {};

export const logEvent = (action, label) => {
  if (isDev) console.log(action, label); // eslint-disable-line no-console
};

export const logDataEvent = (action, data) => {
  if (isDev) console.log(action, data); // eslint-disable-line no-console
};
