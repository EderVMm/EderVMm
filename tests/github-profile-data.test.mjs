import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DAY, dateKey, validateCalendar, fetchCalendar, fetchLanguageTotals } from '../scripts/github-profile-data.mjs';

const NOW = Date.UTC(2026, 11, 5, 16, 44, 50);

function sample(now = NOW) {
  const cutoff = Math.floor(now / DAY) * DAY;
  const days = Array.from({ length: 365 }, (_, index) => ({
    date: dateKey(cutoff - (365 - index) * DAY),
    contributionCount: index === 0 ? 2 : 0,
    contributionLevel: index === 0 ? 'FIRST_QUARTILE' : 'NONE',
  }));
  return {
    startedAt: new Date(cutoff - 365 * DAY).toISOString(),
    endedAt: new Date(cutoff - 1).toISOString(),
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
  assert.equal(days[0].date, '2025-12-05');
  assert.equal(days.at(-1).date, '2026-12-04');
  assert.equal(days[0].contributionCount, 2);
  assert.equal(days.at(-1).contributionCount, 0);
});

test('rejects restricted data and an unanswered restriction field', () => {
  assert.throws(() => validateCalendar({ ...sample(), restrictedContributionsCount: 1 }, NOW), /restricted/);
  assert.throws(() => validateCalendar({ ...sample(), hasAnyRestrictedContributions: true }, NOW), /restricted/);
  assert.throws(() => validateCalendar({ ...sample(), hasAnyRestrictedContributions: undefined }, NOW), /restricted/);
});

test('rejects short, shifted, incomplete or duplicated windows', () => {
  const gap = sample();
  gap.contributionCalendar.weeks[0].contributionDays.shift();
  assert.throws(() => validateCalendar(gap, NOW), /complete/);
  const duplicate = sample();
  duplicate.contributionCalendar.weeks[0].contributionDays[1].date = duplicate.contributionCalendar.weeks[0].contributionDays[0].date;
  assert.throws(() => validateCalendar(duplicate, NOW), /invalid/i);
  const shifted = sample(NOW + DAY);
  shifted.startedAt = sample().startedAt;
  shifted.endedAt = sample().endedAt;
  assert.throws(() => validateCalendar(shifted, NOW), /invalid/i);
  assert.throws(() => validateCalendar(sample(), NOW + DAY * 2), /bounds/i);
});

test('checks the inclusive bounds, levels and verified total', () => {
  assert.throws(() => validateCalendar({ ...sample(), startedAt: undefined }, NOW), /bounds/i);
  assert.throws(() => validateCalendar({ ...sample(), endedAt: '2026-12-05T00:00:00Z' }, NOW), /bounds/i);
  assert.throws(() => validateCalendar({ ...sample(), endedAt: '2026-12-04T23:59:58Z' }, NOW), /bounds/i);
  const wrongLevel = sample();
  wrongLevel.contributionCalendar.weeks[0].contributionDays[0].contributionLevel = 'NONE';
  assert.throws(() => validateCalendar(wrongLevel, NOW), /invalid/i);
  const total = sample();
  total.contributionCalendar.totalContributions++;
  assert.throws(() => validateCalendar(total, NOW), /inconsistent/i);
});

test('requests the same inclusive UTC window used for validation across leap day', async (context) => {
  const now = Date.parse('2024-02-29T21:00:01-03:00');
  const collection = { ...sample(now), endedAt: '2024-02-29T23:59:59Z' };
  const fetched = context.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.pathname, '/graphql');
    const body = JSON.parse(options.body);
    assert.deepEqual(body.variables, {
      login: 'EderVMm', from: '2023-03-02T00:00:00.000Z', to: '2024-02-29T23:59:59.999Z',
    });
    assert.match(body.query, /contributionsCollection\(from: \$from, to: \$to\)/);
    assert.match(body.query, /startedAt\s+endedAt/);
    return Response.json({ data: { user: { login: 'EderVMm', contributionsCollection: collection } } });
  });
  const days = await fetchCalendar('local-fixture', now);
  assert.equal(days.length, 365);
  assert.equal(days.at(-1).date, '2024-02-29');
  assert.equal(fetched.mock.callCount(), 1);
});

test('rejects HTTP and GraphQL errors without exposing the upstream GraphQL message', async (context) => {
  const fake = context.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  await assert.rejects(fetchCalendar('local-fixture', NOW), /HTTP 503/);
  fake.mock.mockImplementation(async () => Response.json({
    data: { user: { login: 'EderVMm', contributionsCollection: sample() } },
    errors: [{ message: 'upstream details' }],
  }));
  await assert.rejects(fetchCalendar('local-fixture', NOW), {
    message: 'GitHub did not return the requested calendar',
  });
  fake.mock.mockImplementation(async () => new Response('upstream details'));
  await assert.rejects(fetchCalendar('local-fixture', NOW), { message: 'GitHub returned invalid JSON' });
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
  fake.mock.mockImplementation(async () => new Response('upstream details'));
  await assert.rejects(fetchLanguageTotals(), { message: 'GitHub returned invalid JSON' });
  fake.mock.mockImplementation(async () => Response.json([
    { id: 1, private: true, owner: { login: 'EderVMm' }, fork: false, language: 'Hidden' },
  ]));
  await assert.rejects(fetchLanguageTotals(), /unexpected/i);
});

test('rejects a language-only artifact when the annual package was requested', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const directory = mkdtempSync(join(root, '.calendar-test-'));
  const svg = join(directory, 'languages.svg');
  try {
    writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg"/>');
    const args = ['-NoProfile', '-File', join(root, 'scripts', 'validate-profile-media.ps1'), '-Directory', directory];
    const optional = spawnSync('pwsh', args, { encoding: 'utf8' });
    assert.ifError(optional.error);
    assert.equal(optional.status, 0, optional.stderr);
    const required = spawnSync('pwsh', [...args, '-RequireCalendar'], { encoding: 'utf8' });
    assert.ifError(required.error);
    assert.notEqual(required.status, 0);
    assert.match(required.stderr, /Required annual calendar package is incomplete/);
  } finally {
    unlinkSync(svg);
    rmdirSync(directory);
  }
});
