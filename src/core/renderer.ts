import * as THREE from 'three';
import { effectivePixelRatio, type QualityProfile } from './quality';

export function createRenderer(
  canvas: HTMLCanvasElement,
  profile: QualityProfile,
): THREE.WebGLRenderer {
  // No MSAA: the post stack draws the scene off screen and only a full-screen pass reaches the
  // canvas, so multisampling it would cost memory and bandwidth and smooth almost nothing.
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: false,
    powerPreference: 'high-performance',
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.setPixelRatio(effectivePixelRatio(window.devicePixelRatio, profile));
  return renderer;
}

/**
 * Keeps the renderer sized to the canvas's CSS box. `onResize` receives CSS pixels
 * so the caller can update camera aspect. Returns a disposer.
 */
export function bindResize(
  renderer: THREE.WebGLRenderer,
  canvas: HTMLCanvasElement,
  onResize?: (width: number, height: number) => void,
): () => void {
  const apply = (): void => {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (width > 0 && height > 0) {
      renderer.setSize(width, height, false);
      onResize?.(width, height);
    }
  };
  const observer = new ResizeObserver(apply);
  observer.observe(canvas);
  apply();
  return () => observer.disconnect();
}
