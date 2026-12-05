import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DAY, LEVELS, dateKey, fetchCalendar, fetchLanguageTotals } from './github-profile-data.mjs';

const palettes = {
  light: ['#f5f5f5', '#252525', '#d0d0d0', '#9a9a9a', '#737373', '#505050', '#252525'],
  dark: ['#161616', '#eeeeee', '#454545', '#737373', '#a0a0a0', '#c7c7c7', '#eeeeee'],
};

function escapeXml(value) {
  return String(value).replace(/[&<>"]/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;',
  })[character]);
}

function card(title, note, rows = [], footer = '') {
  const lines = rows.map(([label, count], index) => {
    const y = 72 + index * 15;
    return `<text class="ink" x="20" y="${y}" font-size="11">${escapeXml(label)}</text>
  <text class="ink" x="330" y="${y}" text-anchor="end" font-size="11">${count}</text>`;
  }).join('\n  ');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="350" height="165" viewBox="0 0 350 165" role="img" aria-labelledby="title desc">
  <title id="title">${escapeXml(title)}</title>
  <desc id="desc">${escapeXml([note, ...rows.map(([label, count]) => label + ' ' + count), footer].filter(Boolean).join('. '))}</desc>
  <style>
    .panel { fill: #f5f5f5; stroke: #767676; }
    .ink { fill: #252525; }
    @media (prefers-color-scheme: dark) {
      .panel { fill: #161616; stroke: #929292; }
      .ink { fill: #eeeeee; }
    }
  </style>
  <rect class="panel" x="1" y="1" width="348" height="163" rx="11"/>
  <g font-family="system-ui, sans-serif">
    <text class="ink" x="20" y="30" font-size="16" font-weight="600">${escapeXml(title)}</text>
    <text class="ink" x="20" y="49" font-size="11">${escapeXml(note)}</text>
    ${lines}
    <text class="ink" x="20" y="151" font-size="10">${escapeXml(footer)}</text>
  </g>
</svg>
`;
}

function annualSvg(days, theme, animated, demo) {
  const [background, ink, ...scale] = palettes[theme];
  const first = days[0].date;
  const last = days.at(-1).date;
  const startRow = new Date(first).getUTCDay();
  const monthLabels = new Map();
  const occupiedWeeks = new Set();
  const squares = days.map(({ date, contributionLevel }, index) => {
    const column = Math.floor((startRow + index) / 7);
    const x = 22 + column * 13;
    const y = 48 + ((startRow + index) % 7) * 13;
    if (date.endsWith('-01') && x >= 34 && x <= 716) monthLabels.set(x, date.slice(5, 7));
    if (contributionLevel !== 'NONE') occupiedWeeks.add(column);
    return `<rect x="${x}" y="${y}" width="10" height="10" rx="2" fill="${scale[LEVELS.indexOf(contributionLevel)]}"/>`;
  }).join('\n  ');
  const months = [...monthLabels].map(([x, label]) =>
    `<text x="${x}" y="43" font-size="9">${label}</text>`).join('\n    ');
  const distance = Math.floor((startRow + days.length - 1) / 7) * 13;
  const pellets = [...occupiedWeeks].map((column) =>
    `<circle cx="${22 + column * 13}" cy="143" r="1.5" fill="${scale[2]}"/>`).join('\n  ');
  const motion = animated ? `  <style>
    @media (prefers-reduced-motion: no-preference) {
      .runner { animation: cross 4.5s linear 1 both; }
      .trail { transform-origin: 22px 143px; animation: clear 4.5s linear 1 both; }
      @keyframes cross { from { transform: translateX(0px); } to { transform: translateX(${distance}px); } }
      @keyframes clear { from { transform: scaleX(0); } to { transform: scaleX(1); } }
    }
  </style>\n` : '';
  const title = demo ? 'Demonstração / Demo' : 'Calendário anual / Annual contributions';
  const description = demo
    ? 'Calendário fictício para testar a renderização. Fictional calendar for rendering checks.'
    : `Contagens diárias / Daily counts. ${days.map((day) => `${day.date}: ${day.contributionCount}`).join('. ')}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="744" height="183" viewBox="0 0 744 183" role="img" aria-labelledby="title desc">
  <title id="title">${title}</title>
  <desc id="desc">${description}</desc>
${motion}  <rect x="1" y="1" width="742" height="181" rx="11" fill="${background}" stroke="${scale[0]}"/>
  <g font-family="system-ui, sans-serif" fill="${ink}">
    <text x="22" y="24" font-size="14" font-weight="600">${title}</text>
    <text x="722" y="24" text-anchor="end" font-size="10">${demo ? 'Calendário fictício / Sample calendar' : `${first} — ${last}`}</text>
    ${months}
    <text x="22" y="170" font-size="10">Menos / Less</text>
    <text x="160" y="170" font-size="10">Mais / More</text>
  </g>
  ${squares}
  ${scale.map((fill, i) => `<rect x="${92 + i * 13}" y="161" width="10" height="10" rx="2" fill="${fill}"/>`).join('\n  ')}
  ${pellets}
  ${animated ? `<rect class="trail" x="22" y="141" width="${distance + 2}" height="4" fill="${background}" transform="scale(0 1)"/>` : ''}
  <g class="runner">
    <path d="M31 137 24 143 31 149A9 9 0 1 1 31 137Z" fill="${ink}"/>
    <circle cx="23" cy="139" r="1.2" fill="${background}"/>
  </g>
</svg>
`;
}

async function renderCalendar(directory, days, demo = false) {
  await Promise.all(Object.keys(palettes).flatMap((theme) => [true, false].map((animated) =>
    writeFile(join(directory, `activity-${theme}${animated ? '' : '-static'}.svg`), annualSvg(days, theme, animated, demo)))));
  if (demo) return;

  const counts = days.map((day) => day.contributionCount);
  let longest = 0;
  let running = 0;
  let active = 0;
  for (const count of counts) {
    running = count === 0 ? 0 : running + 1;
    if (count > 0) active++;
    longest = Math.max(longest, running);
  }
  const today = dateKey(Date.now());
  const last = days.at(-1).date;
  const todayIsEmpty = last === today && counts.at(-1) === 0;
  const activeTail = todayIsEmpty ? counts.slice(0, -1) : counts;
  const finalZero = activeTail.lastIndexOf(0);
  const current = activeTail.length - finalZero - 1;
  const period = `${days[0].date} — ${last}`;
  await Promise.all([
    writeFile(join(directory, 'stats.svg'), card('GitHub Stats', 'Calendário anual / Annual calendar', [
      ['Contribuições / Contributions', counts.reduce((total, count) => total + count, 0)],
      ['Dias ativos / Active days', active],
    ], period)),
    writeFile(join(directory, 'streak.svg'), card('Contribution Streak', 'Dias consecutivos / Consecutive days', [
      ['Atual / Current', current], ['Maior no período / Longest in period', longest],
    ], period)),
  ]);
}

const [mode, directory] = process.argv.slice(2);
if (!['demo', 'live', 'placeholder'].includes(mode) || !directory) {
  throw new Error('Usage: node scripts/profile-media.mjs <demo|live|placeholder> <output>');
}
await mkdir(directory, { recursive: true });
if (mode === 'placeholder') {
  for (const [name, title] of [
    ['stats', 'GitHub Stats'], ['languages', 'Most Used Languages'], ['streak', 'Contribution Streak'],
  ]) {
    await writeFile(join(directory, `${name}.svg`), card(title, 'Dados indisponíveis / Data unavailable'));
  }
} else if (mode === 'demo') {
  const days = Array.from({ length: 365 }, (_, index) => ({
    date: dateKey(Date.UTC(2026, 11, 5) - (364 - index) * DAY),
    contributionLevel: LEVELS[index % 17 < 6 ? (index * 13 % 5) : 0],
  }));
  await renderCalendar(directory, days, true);
} else {
  if ((await readdir(directory)).length) throw new Error('Live output directory must be empty');
  let filesProduced = false;
  if (process.env.PROFILE_CALENDAR === 'true') {
    let days;
    try {
      days = await fetchCalendar(process.env.GITHUB_TOKEN);
    } catch (error) {
      console.warn(`Calendar bundle skipped: ${error.message}`);
    }
    if (days) {
      await renderCalendar(directory, days);
      filesProduced = true;
    }
  }
  let languages;
  try {
    languages = await fetchLanguageTotals();
  } catch (error) {
    console.warn(`Language card skipped: ${error.message}`);
  }
  if (languages) {
    const rows = languages.map(([language, total]) => [
      language.length > 31 ? language.slice(0, 28) + '…' : language, total,
    ]);
    const note = rows.length
      ? 'Principal por repositório público / Primary per public repo'
      : 'Sem linguagem identificada / No language identified';
    await writeFile(join(directory, 'languages.svg'), card('Most Used Languages', note, rows));
    filesProduced = true;
  }
  if (!filesProduced) throw new Error('No source produced a verified asset');
}

