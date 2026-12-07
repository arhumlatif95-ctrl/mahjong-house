// House rules, taken from the scoring card ("Taiwanese Mahjong Scoring & Strategy").
// Every number the game uses lives here, so the group can change a value without
// touching the engine. See RULES.md for how each line of the card was read.

export const DEFAULT_RULES = {
  name: 'Taiwanese 16-tile (house card)',

  // Minimum points needed to declare Mah Jong, by prevailing wind: East, South, West, North.
  minimumByRound: [20, 22, 24, 26],

  // Tiles left in the wall when the hand is declared a draw.
  deadWall: 16,

  // Dealer keeps the deal after winning; on anyone else's win or on a draw it moves on.
  dealerKeepsOnWin: true,

  // Payments. Win on a discard: the discarder pays the full score.
  // Self-draw (or an instant flower win): each of the other three pays the full score.
  // Robbing a gong: the player whose gong was robbed pays.
  concealedGongCollect: 5, // paid by each other player the moment a concealed gong is declared

  // Chasing Wind: the first four discards of a hand are the same tile.
  // The dealer pays each other player 5 (honor tile) or 10 (suited tile). West wind is excluded.
  chasingWind: { enabled: true, honor: 5, suit: 10, excludeWest: true },

  points: {
    // 1 Base scoring
    mahjong: 5,
    closing: 5,
    goodEye: 2,
    noFlower: 1,
    noHonor: 1,
    noFlowerNoHonor: 5,
    flowerEach: 1,
    seatFlower: 1,
    bouquet: 10,
    mixedBouquet: 5,
    eightFlowers: 40,
    // Seven flowers is an instant win worth the round minimum (20/22/24/26).

    // 2 Bonus wins
    selfPick: 1,
    singleWait: 2, // true single wait / calling by pairs / false single wait (one is claimed)
    flowerWallDraw: 5,
    concealedRon: 5,
    concealedTsumo: 10,
    exposedRon: 15,
    exposedTsumo: 10,
    lastTile: 20,
    heavenlyDealer: 200,
    heavenlyNonDealer: 100,
    earthly: 90,
    within7: 50,
    humanWithin4: 80,
    robGong: 10,

    // 3 Suit hands
    twoSuit: 5,
    twoSuitClean: 15,
    semiPure: 30,
    pure: 90,
    fiveTypes: 10,
    pureHonor: 140,

    // 4 Sheung (chow) hands
    allSheung: 5,
    allSheungClean: 15,
    mixDragon: 5,
    mixDragonConcealed: 10,
    pureDragon: 15,
    pureDragonConcealed: 20,
    stepUp: 5,
    allStepUp: 20,
    brothers: { 2: 5, 3: 15 },
    sisters: { 2: 3, 3: 15, 4: 25, 5: 40 },

    // 5 Pong hands
    allPong: 25,
    concealedPongs: { 2: 5, 3: 15, 4: 30, 5: 80 },
    fiveConcealedTsumoNoGong: 100,
    sisterPongs: { 2: 5, 3: 15 },
    unclePongs: { 2: 5, 3: 15, 4: 30, 5: 60 },
    unclePongsWithPair: 80,

    // 6 Winds and dragons
    windPong: 1,
    seatWind: 1,
    roundWind: 1,
    little3Winds: 15,
    big3Winds: 30,
    little4Winds: 50,
    big4Winds: 60,
    dragonPong: 2,
    littleDragons: 20,
    bigDragons: 40,

    // 7 Gongs
    exposedGong: 1,
    concealedGong: 2,
    gongCount: { 2: 5, 3: 15, 4: 20 },

    // 8 Terminals
    simple: 5,
    allTerminalsHonors: 20,
    allTerminals: 40,
    terminalPongPure: 5,
    terminalPongTwoSuits: 20,
    terminalSheungPure: 5,
    terminalSheungTwoSuits: 15,

    // 9 Nico / orphans (concealed, no closing)
    nico: 40,
    nicoGong: 50,
    nico2Gong: 75,
    orphans13: 90,

    // 10 Special hands
    jade: 20,
    ruby: 25,
    diamond: 25,
    chicken: 1,
  },
};

export function minimumFor(rules, roundWind) {
  return rules.minimumByRound[Math.min(roundWind, rules.minimumByRound.length - 1)];
}
