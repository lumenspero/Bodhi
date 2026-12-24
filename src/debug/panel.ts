import type { TuningMenu } from './tuning';

/** Left-hand side of the screen, clear of the figure and the menu box. It scrolls with the wheel. */
const PANEL_STYLE = [
  'position:fixed',
  'top:0',
  'left:0',
  'bottom:0',
  'width:300px',
  'box-sizing:border-box',
  'padding:12px',
  'overflow:auto',
  'background:rgba(6,6,10,0.85)',
  'border-right:1px solid #2a2a33',
  'color:#d8d8e0',
  'font:13px/1.5 ui-monospace,Consolas,monospace',
  // Takes the mouse wheel so it can scroll; in play the captured mouse goes to the game instead.
  'pointer-events:auto',
  'z-index:10',
].join(';');

const HELP = '1 hide   2/3 select   4/5 adjust   6 toggle/run   7 reset all';

/**
 * Mounts the debug panel and its keys, all on the number row so they never clash with play
 * (WASD and arrows move, Space fires, Esc pauses) or the menu. 1 shows or hides it; while shown,
 * 2 and 3 select, 4 and 5 adjust (hold to repeat), 6 toggles or runs, 7 resets everything. It
 * works in every mode. Returns a function that removes the panel and its keys.
 */
export function mountDebugPanel(
  menu: TuningMenu,
  stats: () => string = () => '',
  doc: Document = document,
  win: Window = window,
): () => void {
  const panel = doc.createElement('div');
  panel.id = 'debug-panel';
  panel.style.cssText = PANEL_STYLE;
  doc.body.append(panel);

  /** Redraws the panel; returns the selected row, so a key press can scroll it into view. */
  const render = (): HTMLDivElement | null => {
    panel.style.display = menu.visible ? 'block' : 'none';
    if (!menu.visible) return null;
    const heading = doc.createElement('div');
    heading.textContent = 'DEBUG TUNING';
    heading.style.fontWeight = 'bold';
    const help = doc.createElement('div');
    help.textContent = HELP;
    help.style.opacity = '0.6';
    help.style.marginBottom = '8px';
    const perf = doc.createElement('div');
    perf.textContent = stats();
    perf.style.color = '#ffb27a';
    perf.style.whiteSpace = 'pre-wrap';
    perf.style.marginBottom = '8px';
    let selected: HTMLDivElement | null = null;
    const rows = menu.rows().map((row) => {
      const line = doc.createElement('div');
      line.textContent = `${row.selected ? '>' : ' '} ${row.label}: ${row.value}`;
      if (row.selected) {
        line.style.background = '#3a1410';
        selected = line;
      }
      return line;
    });
    panel.replaceChildren(heading, help, perf, ...rows);
    return selected;
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === '1') {
      if (event.repeat) return;
      menu.toggleVisible();
      render();
      return;
    }
    if (!menu.visible) return;
    switch (event.key) {
      case '2':
        menu.move(-1);
        break;
      case '3':
        menu.move(1);
        break;
      case '4':
        menu.adjust(-1);
        break;
      case '5':
        menu.adjust(1);
        break;
      case '6':
        if (event.repeat) return;
        menu.activate();
        break;
      case '7':
        if (event.repeat) return;
        menu.reset();
        break;
      default:
        return;
    }
    event.preventDefault();
    // Keep the selected row on screen as 2/3 step through a list longer than the panel.
    render()?.scrollIntoView({ block: 'nearest' });
  };

  win.addEventListener('keydown', onKeyDown);
  const timer = win.setInterval(() => {
    if (menu.visible) render();
  }, 500);
  render();
  return () => {
    win.clearInterval(timer);
    win.removeEventListener('keydown', onKeyDown);
    panel.remove();
  };
}
