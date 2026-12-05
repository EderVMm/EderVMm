const ACCOUNT = 'EderVMm';
export const DAY = 86_400_000;
export const dateKey = (time) => new Date(time).toISOString().slice(0, 10);
export const LEVELS = ['NONE', 'FIRST_QUARTILE', 'SECOND_QUARTILE', 'THIRD_QUARTILE', 'FOURTH_QUARTILE'];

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
  if (days.length < 365 || days.length > 367) throw new Error('Expected a complete annual window');
  let previous = null;
  let total = 0;
  for (const day of days) {
    const { date, contributionCount, contributionLevel } = day ?? {};
    const time = Date.parse(date);
    if (!Number.isFinite(time) || dateKey(time) !== date ||
        (previous !== null && time - previous !== DAY) ||
        !Number.isSafeInteger(contributionCount) || contributionCount < 0 ||
        !LEVELS.includes(contributionLevel) || (contributionCount === 0) !== (contributionLevel === 'NONE')) {
      throw new Error('Invalid or missing calendar day');
    }
    previous = time;
    total += contributionCount;
  }
  const today = Date.parse(dateKey(now));
  if (previous < today - DAY || previous > today ||
      !Number.isSafeInteger(total) || total !== calendar.totalContributions) {
    throw new Error('Stale calendar or inconsistent contribution total');
  }
  return days;
}

export async function fetchCalendar(token) {
  if (!token) throw new Error('GITHUB_TOKEN unavailable');
  const response = await github('/graphql', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query: `query ($login: String!) {
        user(login: $login) {
          login
          contributionsCollection {
            restrictedContributionsCount
            hasAnyRestrictedContributions
            contributionCalendar {
              totalContributions
              weeks { contributionDays { date contributionCount contributionLevel } }
            }
          }
        }
      }`,
      variables: { login: ACCOUNT },
    }),
  });
  const { data, errors } = await response.json();
  if (errors?.length || data?.user?.login?.toLowerCase() !== ACCOUNT.toLowerCase()) {
    throw new Error('GitHub did not return the requested calendar');
  }
  return validateCalendar(data.user.contributionsCollection);
}

export async function fetchLanguageTotals() {
  const totals = new Map();
  const seen = new Set();
  // Read only the account's public listing metadata. No repository contents or language endpoints.
  for (let page = 1; page <= 10; page++) {
    const response = await github(`/users/${ACCOUNT}/repos?type=owner&per_page=100&page=${page}`);
    const repositories = await response.json();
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
