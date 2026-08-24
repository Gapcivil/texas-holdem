// Evaluates the best 5-card poker hand out of 7 cards.
//
// A hand's strength is an array: [category, ...tiebreakers], compared
// element by element. Higher is better.
//
//   8 straight flush   7 four of a kind   6 full house   5 flush
//   4 straight         3 three of a kind  2 two pair     1 pair   0 high card

const RANK_VALUE = {
  2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9,
  T: 10, J: 11, Q: 12, K: 13, A: 14,
};

const RANK_NAME = {
  2: 'Two', 3: 'Three', 4: 'Four', 5: 'Five', 6: 'Six', 7: 'Seven',
  8: 'Eight', 9: 'Nine', 10: 'Ten', 11: 'Jack', 12: 'Queen', 13: 'King', 14: 'Ace',
};

const RANK_PLURAL = {
  2: 'Twos', 3: 'Threes', 4: 'Fours', 5: 'Fives', 6: 'Sixes', 7: 'Sevens',
  8: 'Eights', 9: 'Nines', 10: 'Tens', 11: 'Jacks', 12: 'Queens', 13: 'Kings', 14: 'Aces',
};

function rankValue(card) {
  return RANK_VALUE[card[0]];
}

// Score exactly five cards.
function scoreFive(cards) {
  const values = cards.map(rankValue).sort((a, b) => b - a);
  const suit = cards[0][1];
  const isFlush = cards.every((c) => c[1] === suit);

  const unique = [...new Set(values)];
  let straightHigh = 0;
  if (unique.length === 5) {
    if (unique[0] - unique[4] === 4) {
      straightHigh = unique[0];
    } else if (unique[0] === 14 && unique[1] === 5) {
      straightHigh = 5; // the wheel: A-2-3-4-5, ace plays low
    }
  }

  const counts = new Map();
  for (const v of values) counts.set(v, (counts.get(v) || 0) + 1);

  // Groups sorted by how many of that rank, then by rank.
  const groups = [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || b.value - a.value);

  const g = groups.map((x) => x.value);

  if (isFlush && straightHigh) return [8, straightHigh];
  if (groups[0].count === 4) return [7, g[0], g[1]];
  if (groups[0].count === 3 && groups[1].count === 2) return [6, g[0], g[1]];
  if (isFlush) return [5, ...values];
  if (straightHigh) return [4, straightHigh];
  if (groups[0].count === 3) return [3, g[0], g[1], g[2]];
  if (groups[0].count === 2 && groups[1].count === 2) return [2, g[0], g[1], g[2]];
  if (groups[0].count === 2) return [1, g[0], g[1], g[2], g[3]];
  return [0, ...values];
}

function compareScores(a, b) {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av !== bv) return av > bv ? 1 : -1;
  }
  return 0;
}

// All 21 five-card subsets of seven cards, brute-forced. Plenty fast here.
function evaluateSeven(cards) {
  if (cards.length < 5) throw new Error('need at least 5 cards to evaluate');

  let bestScore = null;
  let bestCards = null;

  const n = cards.length;
  for (let a = 0; a < n - 4; a++) {
    for (let b = a + 1; b < n - 3; b++) {
      for (let c = b + 1; c < n - 2; c++) {
        for (let d = c + 1; d < n - 1; d++) {
          for (let e = d + 1; e < n; e++) {
            const combo = [cards[a], cards[b], cards[c], cards[d], cards[e]];
            const score = scoreFive(combo);
            if (!bestScore || compareScores(score, bestScore) > 0) {
              bestScore = score;
              bestCards = combo;
            }
          }
        }
      }
    }
  }

  return { score: bestScore, cards: bestCards, name: describe(bestScore) };
}

function describe(score) {
  const [cat, a, b] = score;
  switch (cat) {
    case 8:
      return a === 14 ? 'Royal Flush' : `Straight Flush, ${RANK_NAME[a]}-high`;
    case 7:
      return `Four of a Kind, ${RANK_PLURAL[a]}`;
    case 6:
      return `Full House, ${RANK_PLURAL[a]} full of ${RANK_PLURAL[b]}`;
    case 5:
      return `Flush, ${RANK_NAME[a]}-high`;
    case 4:
      return `Straight, ${RANK_NAME[a]}-high`;
    case 3:
      return `Three of a Kind, ${RANK_PLURAL[a]}`;
    case 2:
      return `Two Pair, ${RANK_PLURAL[a]} and ${RANK_PLURAL[b]}`;
    case 1:
      return `Pair of ${RANK_PLURAL[a]}`;
    default:
      return `${RANK_NAME[a]}-high`;
  }
}

module.exports = { evaluateSeven, compareScores, scoreFive, rankValue };
