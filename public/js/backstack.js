// Back closes what's open (2.7.0): on Android, and in any browser, Back used to leave Tabi even with a card
// open. Now each open card, sheet or Settings page is a layer, and Back closes the top one first.
//
// The browser's history holds one entry per open layer, marked { layer: how many are open }. Back lands
// on an entry with a lower number, and the layers above that number close. Closing one any other way
// (the X, a swipe, Escape) takes its entry back out a moment later, so Back never does nothing.
// A conversation in Chat has its own entry (chat.js), which counts as no layers.

export function createBackstack(win) {
  const layers = [];
  let timer = 0, leaving = false;
  const depth = () => win.history.state?.layer || 0;
  const mark = () => { for (let d = depth() + 1; d <= layers.length; d++) win.history.pushState({ layer: d }, ''); };
  // After a layer closed by itself: take out its history entry, unless another has opened meanwhile
  function settle() {
    win.clearTimeout(timer);
    timer = win.setTimeout(() => { if (!leaving && depth() > layers.length) { leaving = true; win.history.back(); } }, 400);
  }
  win.addEventListener('popstate', () => {
    if (leaving) { leaving = false; mark(); settle(); return; }
    while (layers.length > depth()) layers.pop().close();
    settle(); // came back onto the entry of a layer that has gone: keep going
  });
  // A reload keeps the history entry but not what was open
  if (depth()) win.history.replaceState(null, '');
  return {
    // Something opened. Returns what to call when it closes.
    open(close) {
      const layer = { close };
      layers.push(layer);
      if (!leaving) mark();
      return () => {
        const i = layers.indexOf(layer);
        if (i < 0) return;
        layers.splice(i, 1);
        settle();
      };
    },
    count: () => layers.length,
  };
}
const stack = typeof window !== 'undefined' && window.history?.pushState && window.addEventListener ? createBackstack(window) : null;
export const openLayer = (close) => (stack ? stack.open(close) : () => {});
