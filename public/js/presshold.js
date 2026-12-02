// Press and hold the map to drop a pin: the rules, as plain functions so Node can test them (map.js uses them).
//
// iPhones report every pixel a resting finger wobbles, and MapLibre starts panning the map after 3 px, so
// before 1.9.1 the hold was cancelled by the map's own movestart before it finished. Now the finger can
// wander up to HOLD_SLOP px and the pin still drops (the map may creep that little); further than that is a
// pan, and a second finger is a pinch.
export const HOLD_MS = 550;
export const HOLD_SLOP = 14;
export const holdMoved = (from, to) => Math.hypot(to.x - from.x, to.y - from.y) > HOLD_SLOP;
// Phones fire contextmenu for their own long press too. Only one that doesn't come straight after a touch is
// a right-click, which also drops a pin, including on a laptop with a touchscreen.
export const isRightClick = (lastTouchAt, now = Date.now()) => now - lastTouchAt > 1000;
