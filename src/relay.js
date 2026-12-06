// Minimal sample code so the repo has something to test and merge.
'use strict';

/** Classifies a semver bump: PATCH, MINOR or MAJOR. */
function classifyBump(from, to) {
  const [a, b] = [from, to].map((v) => v.replace(/^v/, '').split('.').map(Number));
  if (b[0] !== a[0]) return 'MAJOR';
  if (b[1] !== a[1]) return 'MINOR';
  return 'PATCH';
}

module.exports = { classifyBump };
