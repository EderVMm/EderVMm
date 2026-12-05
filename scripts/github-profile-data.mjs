const ACCOUNT = 'EderVMm';
export const DAY = 86_400_000;
const ANNUAL_DAYS = 365;
export const dateKey = (time) => new Date(time).toISOString().slice(0, 10);
export const LEVELS = ['NONE', 'FIRST_QUARTILE', 'SECOND_QUARTILE', 'THIRD_QUARTILE', 'FOURTH_QUARTILE'];

function annualWindow(now) {
  const midnight = Math.floor(now / DAY) * DAY;
  return { start: midnight - ANNUAL_DAYS * DAY, end: midnight - 1 };
}

function diagnosticDate(value) {
  const instant = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(instant) ? new Date(instant).toISOString() : null;
}

async function github(url, options = {}) {
  const response = await fetch(new URL(url, 'https://api.github.com'), {
    ...options,
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'EderVMm-profile-media',
      ...options.headers,
    },
  });
  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);
  return response;
}

async function readGitHubJson(response) {
  try {
    return await response.json();
  } catch {
    throw new Error('GitHub returned invalid JSON');
  }
}

export function validateCalendar(collection, now = Date.now()) {
  if (collection?.restrictedContributionsCount !== 0 || collection.hasAnyRestrictedContributions !== false) {
    throw new Error('The calendar may include restricted contributions');
  }
  const calendar = collection.contributionCalendar;
  if (!Array.isArray(calendar?.weeks) || calendar.weeks.length > 54 ||
      !calendar.weeks.every((week) => Array.isArray(week?.contributionDays) && week.contributionDays.length <= 7)) {
    throw new Error('Invalid calendar structure');
  }
  const days = calendar.weeks.flatMap((week) => week.contributionDays);
  const { start, end } = annualWindow(now);
  const startedAt = diagnosticDate(collection.startedAt);
  const endedAt = diagnosticDate(collection.endedAt);
  const details = JSON.stringify({
    from: new Date(start).toISOString(), to: new Date(end).toISOString(),
    startedAt, endedAt, firstDay: diagnosticDate(days[0]?.date),
    lastDay: diagnosticDate(days.at(-1)?.date), days: days.length,
  });
  // GraphQL may serialize the inclusive last second without fractional precision.
  if (Date.parse(startedAt) !== start ||
      ![end, end - 999].includes(Date.parse(endedAt))) {
    throw new Error(`Unexpected calendar bounds: ${details}`);
  }
  if (days.length !== ANNUAL_DAYS) throw new Error(`Expected a complete annual window: ${details}`);
  let total = 0;
  for (const [index, day] of days.entries()) {
    const { date, contributionCount, contributionLevel } = day ?? {};
    if (date !== dateKey(start + index * DAY)) throw new Error(`Invalid or missing calendar day: ${details}`);
    if (!Number.isSafeInteger(contributionCount) || contributionCount < 0 ||
        !LEVELS.includes(contributionLevel) || (contributionCount === 0) !== (contributionLevel === 'NONE')) {
      throw new Error('Invalid calendar contribution count or level');
    }
    total += contributionCount;
  }
  if (!Number.isSafeInteger(total) || total !== calendar.totalContributions) {
    throw new Error('Inconsistent contribution total');
  }
  return days;
}

export async function fetchCalendar(token, now = Date.now()) {
  if (!token) throw new Error('GITHUB_TOKEN unavailable');
  const { start, end } = annualWindow(now);
  const response = await github('/graphql', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query: `query ($login: String!, $from: DateTime!, $to: DateTime!) {
        user(login: $login) {
          login
          contributionsCollection(from: $from, to: $to) {
            startedAt
            endedAt
            restrictedContributionsCount
            hasAnyRestrictedContributions
            contributionCalendar {
              totalContributions
              weeks { contributionDays { date contributionCount contributionLevel } }
            }
          }
        }
      }`,
      variables: { login: ACCOUNT, from: new Date(start).toISOString(), to: new Date(end).toISOString() },
    }),
  });
  const { data, errors } = (await readGitHubJson(response)) ?? {};
  if (errors?.length || data?.user?.login?.toLowerCase() !== ACCOUNT.toLowerCase()) {
    throw new Error('GitHub did not return the requested calendar');
  }
  const days = validateCalendar(data.user.contributionsCollection, now);
  console.info(`Calendar window: ${days[0].date} to ${days.at(-1).date} UTC (${days.length} days)`);
  return days;
}

export async function fetchLanguageTotals() {
  const totals = new Map();
  const seen = new Set();
  // Read only the account's public listing metadata. No repository contents or language endpoints.
  for (let page = 1; page <= 10; page++) {
    const response = await github(`/users/${ACCOUNT}/repos?type=owner&per_page=100&page=${page}`);
    const repositories = await readGitHubJson(response);
    if (!Array.isArray(repositories) || repositories.length > 100) throw new Error('Invalid public listing');
    for (const repository of repositories) {
      const { id, private: isPrivate, owner, fork, language } = repository ?? {};
      if (!Number.isSafeInteger(id) || seen.has(id) || isPrivate !== false || typeof fork !== 'boolean' ||
          owner?.login?.toLowerCase() !== ACCOUNT.toLowerCase() ||
          (language !== null && (typeof language !== 'string' || !language.trim() || language.length > 48))) {
        throw new Error('Unexpected entry in the public listing');
      }
      seen.add(id);
      if (!fork && language !== null) totals.set(language, (totals.get(language) ?? 0) + 1);
    }
    const hasNext = response.headers.get('link')?.includes('rel="next"');
    if (!hasNext) return [...totals].sort(([a, n], [b, m]) => m - n || a.localeCompare(b)).slice(0, 5);
  }
  throw new Error('Public listing exceeded the page limit');
}
