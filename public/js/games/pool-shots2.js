// Recorded pool shots for the hash check (TA-29, TA-34): a full game played by dev/pool-shots.mjs, and the
// game's hash after every shot. The server (in the tests) and every phone (Games → Check pool on this
// phone) replay them and must get exactly these hashes. Made with: node dev/pool-shots.mjs --v2 --write 3
// Version 2 physics (spin). 28 shots; fouls: 6 wrong, 1 scratch; ends: eight.
export const SEED = 3;
export const VERSION = 2;
// [x, y, power, cue ball x, cue ball y, side spin, top spin]: the cue ball spot is null unless it's in hand
export const SHOTS = [
  [65517,1595,100,786432,869653,0,0],
  [21316,61973,53,null,null,7,-63],
  [-60181,-25948,83,null,null,-2,-64],
  [-65093,-7609,65,null,null,-6,-69],
  [-53544,37790,55,null,null,-8,-55],
  [-63983,-14184,67,null,null,5,-65],
  [61751,21950,77,null,null,-15,-61],
  [61544,22522,47,null,null,-12,-52],
  [-59752,-26920,73,null,null,-2,-67],
  [19553,-62551,55,null,null,11,-54],
  [-63377,-16683,77,null,null,-6,-59],
  [-54218,36815,64,null,null,7,-56],
  [61546,22518,69,917504,917504,1,-49],
  [62074,21019,71,917504,917504,-2,-47],
  [64111,-13591,64,917504,917504,-9,-66],
  [61190,-23468,73,917504,917504,0,-62],
  [65334,5139,69,917504,917504,-28,26],
  [-65428,-3764,75,null,null,-14,-66],
  [-19378,62606,46,null,null,-9,-53],
  [65332,5163,63,null,null,12,-19],
  [63681,15483,72,917504,917504,-7,-69],
  [56661,32932,51,null,null,-1,-55],
  [58293,29948,45,null,null,-4,-23],
  [34426,-55766,59,null,null,-27,-28],
  [63206,-17319,77,917504,917504,13,-67],
  [47031,45641,50,null,null,27,30],
  [-34546,55691,60,null,null,0,-16],
  [61325,-23113,73,null,null,-3,-49],
];
export const HASHES = ["dac352a1","6915209e","13f4a0f3","d10595f0","868836ce","a9fe327e","bc263dc3","907064e7","91376cba","f2db1b30","26a46f19","abee79bd","36136328","07fcb09c","fbd2417a","1089ec13","a9e11baa","0955833c","ca8b33ad","52f7170d","608d36f8","b43425b7","78b55b81","c7355408","2d7f80c9","c1c87a26","d35d6ad6","1afb7bd4"];
export const FINAL = '1afb7bd4';
export const shotOf = ([x, y, p, cx, cy, sx, sy]) => ({ x, y, p, ...(cx == null ? {} : { c: [cx, cy] }), ...(sx || sy ? { s: [sx, sy] } : {}) });
