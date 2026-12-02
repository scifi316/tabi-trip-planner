// The colours people and subgroups wear, and the check every stored colour has to pass.
// A colour ends up inside style="background:…" on every phone, so anything but #rrggbb could
// smuggle in CSS: one person could cover everyone's screen with their map bubble (TA-41).
export const COLORS = ['#E60012', '#F39700', '#00A672', '#009BBF', '#8F76D6', '#C1A470', '#00AC9B', '#E85298', '#0079C2', '#9CAEB7'];
export const isColor = (c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
// A palette colour for someone whose stored colour isn't one (steady per person, so it doesn't change on every start)
export const paletteColor = (id) => COLORS[Math.abs(Number(id) || 0) % COLORS.length];
