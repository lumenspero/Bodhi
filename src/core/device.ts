import type { DeviceHints } from './quality';

/** Reads device hints from the browser. Safe to call where navigator is missing (returns desktop). */
export function detectDeviceHints(): DeviceHints {
  if (typeof navigator === 'undefined') {
    return { mobile: false };
  }
  const ua = navigator.userAgent ?? '';
  const touch = (navigator.maxTouchPoints ?? 0) > 1;
  const mobile = /Mobi|Android|iPhone|iPad/i.test(ua) || touch;
  const cores = navigator.hardwareConcurrency;
  return cores === undefined ? { mobile } : { mobile, logicalCores: cores };
}
