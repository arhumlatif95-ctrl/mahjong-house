# How the scoring card is implemented

Every point value lives in `src/engine/rules.js`. Change a number there and restart the server; nothing else needs editing.

The server checks every hand, so a player can only declare Mah Jong when the hand is complete **and** worth at least the round minimum. The Mah Jong button appears only when it is legal, with the points shown on it. That means "False Mah Jong" and "Penalty for not verifying gong" can't happen online, so those penalties aren't needed.

## Table rules

| Card says | What the game does |
|---|---|
| Minimum points for the round (20/22/24/26) | 20 in the East round, 22 South, 24 West, 26 North |
| If a draw, dealer moves to next seat | Yes. The dealer also keeps the deal after winning, and passes it when someone else wins *(assumed: the card doesn't say)* |
| Dice on the wall | The server shuffles. Dice aren't needed |
| Who pays *(not on the card)* | Win on a discard: the discarder pays the full score. Self-draw or flower win: each of the other three pays the full score. Robbed gong: the robbed player pays |
| Concealed gong: collect 5 points from each | Paid immediately when the gong is declared, even if the hand ends in a draw |
| Chasing Wind: 5 (honor) / 10 (suit tile), no West | If the first four discards of a hand are the same tile with no claims, the dealer pays each other player 5 (honor) or 10 (suited). West wind doesn't count |
| Hand size | 16 tiles, winning on the 17th (five sets plus a pair). 16 tiles stay in the wall when the hand is declared a draw |

## How each item was read

Stacking: items add together, except that a bigger version of the same pattern replaces the smaller one. Examples: Big Dragons replaces the 2-per-dragon-pong points, Little 4 Winds replaces the 1-per-wind-pong points (seat and round wind still score), and 4 concealed pongs replaces 3. The game tries every way of splitting the hand into sets and keeps the highest total.

- **Closing (5):** added to every standard win (five sets plus a pair), but not to Nico Nico or Thirteen Orphans, since the card marks those "no closing".
- **No Flower / +1 No Honor (1) and No Flower or Honor (5):** no flowers = 1, no honors = 1, both = 5.
- **Each flower (1), +1 flower of the seat:** the flower and season numbered for your seat (East 1, South 2, West 3, North 4) each score an extra point.
- **Bouquet 10 / Mixed Bouquet 5:** Bouquet = all four Flowers or all four Seasons (10 each). Mixed Bouquet = numbers 1, 2, 3 and 4 collected across both sets without completing either one.
- **Seven Flowers:** instant win worth the round minimum, paid by all three. **Eight Flowers:** 40 plus the bouquets.
- **True Single Wait / Calling by Pairs / False Single Wait (2):** scores 2 once if the hand was waiting on exactly one tile, was waiting on the pair, or was waiting on two pairs.
- **Self Draw from Flower Wall (5):** self-draw on the replacement tile after a flower.
- **Fully Concealed:** no exposed melds; concealed gongs are allowed.
- **Fully Exposed:** all five sets exposed.
- **Early wins:** the single highest one that applies. Heavenly = winning on your first draw with no claims yet. Earthly = winning on the dealer's first discard. Human Hand = a non-dealer winning on a discard within the first 4 discards, before any claim. Within 7 = any win within the first 7 discards.
- **Two Suit Hand:** exactly two of the three number suits and no winds or dragons (they count as suits of their own, as in "5 Suits"). With no flowers either, it scores the 15-point version instead. **5 Suits:** all three suits plus at least one dragon and one wind.
- **Step-Up:** three sheungs starting on consecutive numbers (for example 123, 234, 345), in any suits. **All Step-Up:** five sheungs that all step up.
- **Brothers:** identical sheungs in the same suit. **Sisters:** sheungs with the same numbers in different suits. The 4-set and 5-set tiers count every sheung with those numbers.
- **Sister Pongs:** pongs of the same number in different suits. **Uncle Pongs:** pongs of consecutive numbers in one suit. The 80-point version needs five in a row plus the next number as the pair.
- **Concealed Pongs:** pongs you built yourself. A pong completed by someone's discard doesn't count. As the card says, all gongs count as concealed pongs.
- **Gong in 2 / 3 / 4 Ways:** read as holding 2, 3 or 4 gongs.
- **Terminal Pong (111, 999) Pure:** pongs of 1 and 9 in the same suit; the 20-point version is that in two suits. Terminal Sheung works the same way with 123 and 789.
- **Nico Nico:** seven pairs plus one pong, fully concealed. "With Gong" = four identical tiles used as two of the pairs.
- **Thirteen Orphans:** each 1, 9 and honor once, one extra of any of them as the pair, plus any pong or sheung.
- **Jade / Ruby / Diamond:** these add on top of Semi-Pure (30), since every Jade hand is also semi-pure.

## Questions for the group

These parts of the card were unclear. The game uses the reading shown above, and each one is a one-line change in `rules.js` or `scoring.js`.

1. **Chicken Hand** is worth 1 plus the base of 5, which can never reach the 20 minimum. Is a chicken hand exempt from the minimum, or should it be removed?
2. **Diamond Hand:** the card shows both 25 and a separate 80 in that row. The game uses 25.
3. **Sixteen Orphan Hand (50):** the description on the card is garbled, so this hand isn't in the game yet. What exactly is the hand?
4. **Seven Flowers:** some groups let the holder of seven flowers take the eighth from whoever holds it, for the Eight Flowers score. Should that happen?
5. **Payments and dealer:** confirm that the discarder pays alone, that self-draws are paid by all three, and that there's no extra charge for the dealer.
