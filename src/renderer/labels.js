'use strict';
// Names for the codes stored on cards. Used by the screens (as window.CardLabels) and by the main process.
(function (root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make(); else root.CardLabels = make();
})(typeof self !== 'undefined' ? self : this, () => ({
  CONDITION: { mint: 'Mint', near_mint: 'Near Mint', lightly_played: 'Lightly Played', moderately_played: 'Moderately Played', heavily_played: 'Heavily Played', damaged: 'Damaged' },
  CONDITION_SHORT: { mint: 'M', near_mint: 'NM', lightly_played: 'LP', moderately_played: 'MP', heavily_played: 'HP', damaged: 'DMG', unconditioned: 'UC' },
  TREATMENT: { showcase: 'Showcase', extendedart: 'Extended art', borderless: 'Borderless', fullart: 'Full art' },
}));
