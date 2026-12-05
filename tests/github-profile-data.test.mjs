import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DAY, dateKey, validateCalendar, fetchCalendar, fetchLanguageTotals } from '../scripts/github-profile-data.mjs';

const NOW = Date.UTC(2026, 11, 5);

function sample() {
  const days = Array.from({ length: 365 }, (_, index) => ({
    date: dateKey(NOW - (364 - index) * DAY),
    contributionCount: index === 0 ? 2 : 0,
    contributionLevel: index === 0 ? 'FIRST_QUARTILE' : 'NONE',
  }));
  return {
    hasAnyRestrictedContributions: false,
    restrictedContributionsCount: 0,
    contributionCalendar: {
      totalContributions: 2,
      weeks: Array.from({ length: 53 }, (_, index) => ({
        contributionDays: days.slice(index * 7, index * 7 + 7),
      })),
    },
  };
}

test('preserves an entire annual calendar including verified zero days', () => {
  const days = validateCalendar(sample(), NOW);
  assert.equal(days.length, 365);
  assert.equal(days[0].contributionCount, 2);
  assert.equal(days.at(-1).contributionCount, 0);
});

test('rejects restricted data and an unanswered restriction field', () => {
  assert.throws(() => validateCalendar({ ...sample(), restrictedContributionsCount: 1 }, NOW), /restricted/);
  assert.throws(() => validateCalendar({ ...sample(), hasAnyRestrictedContributions: undefined }, NOW), /restricted/);
});

test('rejects gaps, duplicate dates, stale windows and mismatched totals', () => {
  const gap = sample();
  gap.contributionCalendar.weeks[0].contributionDays.shift();
  assert.throws(() => validateCalendar(gap, NOW), /complete/);
  const duplicate = sample();
  duplicate.contributionCalendar.weeks[0].contributionDays[1].date = duplicate.contributionCalendar.weeks[0].contributionDays[0].date;
  assert.throws(() => validateCalendar(duplicate, NOW), /invalid/i);
  assert.throws(() => validateCalendar(sample(), NOW + DAY * 2), /stale/i);
  const total = sample();
  total.contributionCalendar.totalContributions++;
  assert.throws(() => validateCalendar(total, NOW), /inconsistent/);
});

test('does not call GraphQL without a token', async (context) => {
  const fetched = context.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected request'));
  await assert.rejects(fetchCalendar(''), /GITHUB_TOKEN/);
  assert.equal(fetched.mock.callCount(), 0);
});

test('counts public primary languages across pages without per-repository requests', async (context) => {
  const entry = (id, fork, language) => ({ id, fork, language, private: false, owner: { login: 'EderVMm' } });
  const fetched = context.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.pathname, '/users/EderVMm/repos');
    assert.equal(options.headers.Authorization, undefined);
    return url.searchParams.get('page') === '1'
      ? Response.json([entry(1, false, 'TypeScript'), entry(2, true, 'Lua')], { headers: { link: '<page2>; rel="next"' } })
      : Response.json([entry(3, false, 'TypeScript'), entry(4, false, null), entry(5, false, 'CSS')]);
  });
  assert.deepEqual(await fetchLanguageTotals(), [['TypeScript', 2], ['CSS', 1]]);
  assert.equal(fetched.mock.callCount(), 2);
});

test('distinguishes an empty public listing from an upstream failure', async (context) => {
  const fake = context.mock.method(globalThis, 'fetch', async () => Response.json([]));
  assert.deepEqual(await fetchLanguageTotals(), []);
  fake.mock.mockImplementation(async () => new Response(null, { status: 503 }));
  await assert.rejects(fetchLanguageTotals(), /503/);
  fake.mock.mockImplementation(async () => Response.json([
    { id: 1, private: true, owner: { login: 'EderVMm' }, fork: false, language: 'Hidden' },
  ]));
  await assert.rejects(fetchLanguageTotals(), /unexpected/i);
});
