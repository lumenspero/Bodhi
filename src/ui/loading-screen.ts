/** Seconds the screen takes to fade once the game is ready. */
const FADE_SECONDS = 0.8;

const STYLE = `
.loading {
  position: fixed; inset: 0; z-index: 100; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 28px; background: #050507;
  transition: opacity ${FADE_SECONDS}s ease;
}
.loading.done { opacity: 0; pointer-events: none; }
.loading-title {
  /* Letter spacing trails the last letter; pad the front by the same so the word is centred. */
  padding-left: 0.3em; letter-spacing: 0.3em; color: rgba(125, 255, 176, 0.6);
  font: 300 clamp(32px, 5vw, 72px) system-ui, sans-serif;
  text-shadow: 0 0 28px rgba(61, 255, 136, 0.25);
}
.loading-bar { width: min(240px, 50vw); height: 2px; background: rgba(61, 255, 136, 0.18); }
.loading-fill {
  height: 100%; background: #7dffb0; box-shadow: 0 0 6px rgba(61, 255, 136, 0.5);
  transform: scaleX(0); transform-origin: left; transition: transform 0.25s ease-out;
}
.loading-error { color: rgba(190, 230, 205, 0.85); font: 500 15px system-ui, sans-serif; }
.loading-error:empty { display: none; }`;

/**
 * Covers the page while the game loads, so the scene and the menu are first seen complete. It also
 * keeps key presses from reaching the menu behind it.
 */
export class LoadingScreen {
  private readonly root = document.createElement('div');
  private readonly bar = document.createElement('div');
  private readonly fill = document.createElement('div');
  private readonly error = document.createElement('div');
  private readonly blockKey = (event: KeyboardEvent): void => event.stopPropagation();

  constructor(parent: HTMLElement = document.body) {
    const style = document.createElement('style');
    style.textContent = STYLE;
    this.root.className = 'loading';
    const title = document.createElement('div');
    title.className = 'loading-title';
    title.textContent = 'BODHI';
    this.bar.className = 'loading-bar';
    this.bar.setAttribute('role', 'progressbar');
    this.bar.setAttribute('aria-label', 'Loading');
    this.fill.className = 'loading-fill';
    this.bar.append(this.fill);
    this.error.className = 'loading-error';
    this.error.setAttribute('role', 'alert');
    this.root.append(style, title, this.bar, this.error);
    parent.append(this.root);
    window.addEventListener('keydown', this.blockKey, true);
  }

  /** Fills the bar to `share` (0 to 1). */
  setProgress(share: number): void {
    this.fill.style.transform = `scaleX(${share})`;
    this.bar.setAttribute('aria-valuenow', String(Math.round(share * 100)));
  }

  /** Fades out and hands the keys back. */
  finish(): void {
    window.removeEventListener('keydown', this.blockKey, true);
    this.root.classList.add('done');
    setTimeout(() => this.root.remove(), FADE_SECONDS * 1000 + 100);
  }

  /** Stays up and says the game could not load. */
  fail(): void {
    this.bar.style.display = 'none';
    this.error.textContent = 'The game could not load. Refresh the page to try again.';
  }
}
