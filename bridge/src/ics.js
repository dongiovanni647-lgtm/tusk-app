// 家族カレンダーの予定 → iCalendar(ICS) に変換する。外部ライブラリなし。
// 区分のルール（タイトルの先頭のしるしで決める。しるしが無ければ「プライベート」）:
//   し   → 仕事       ぷ → プライベート       りょ → 両方（仕事でもありプライベートでもある）
//   【仕事】【プライベート】【両方】（[ ] や ［ ］ も可）も使える。
// かなのしるしは、直後がひらがなだと普通の言葉とみなして無視する（例: 「しゅくだい」「りょうり」）。
// しるしのあとに空白や「:」「・」などを置けば、ひらがなの言葉もそのまま続けられる（例: 「し しごと」）。

export const TZ = 'Asia/Tokyo';
const BRACKET_RE = /^\s*[【[［]\s*(仕事|プライベート|両方)\s*[】\]］][\s　]*/;
const KANA_RE = /^\s*(し|ぷ|りょ)(?![\u3041-\u309F])[\s　]*[:：\/／・、,，.．\-－]?[\s　]*/;
const KANA_CAT = { し: '仕事', ぷ: 'プライベート', りょ: '両方' };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const FREQ = { daily: 'DAILY', weekly: 'WEEKLY', monthly: 'MONTHLY', yearly: 'YEARLY' };
const enc = new TextEncoder();

// タイトル → { cat: '仕事'|'プライベート'|'両方', title: しるしを除いたタイトル }
export function classify(raw) {
  const t = String(raw == null ? '' : raw);
  for (const [re, pick] of [[BRACKET_RE, (m) => m[1]], [KANA_RE, (m) => KANA_CAT[m[1]]]]) {
    const m = re.exec(t);
    if (m) {
      const rest = t.slice(m[0].length).trim();
      if (rest) return { cat: pick(m), title: rest }; // しるしだけのタイトルは、しるしとみなさない
    }
  }
  return { cat: 'プライベート', title: t.trim() };
}

export const categoryOf = (title) => classify(title).cat;
export const isWork = (title) => categoryOf(title) === '仕事';

// テキスト値のエスケープ（RFC 5545）
export const esc = (s) =>
  String(s == null ? '' : s)
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');

// 1行は75オクテットまで。超える分は改行＋空白で続ける。UTF-8の文字の途中では切らない。
export function fold(line) {
  if (enc.encode(line).length <= 75) return line;
  const out = [];
  let cur = '';
  let len = 0;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (len + b > 75) {
      out.push(cur);
      cur = ' ';
      len = 1;
    }
    cur += ch;
    len += b;
  }
  out.push(cur);
  return out.join('\r\n');
}

const compact = (d) => d.replaceAll('-', '');
const pad = (n) => String(n).padStart(2, '0');
const mins = (t) => {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
};

export function addDays(d, n) {
  const [y, m, dd] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, dd + n)).toISOString().slice(0, 10);
}

// 終了の日付と時刻。終了が無い・開始と同じなら1時間、開始より前なら翌日の時刻とみなす。
export function endOf(date, time, endTime) {
  const start = mins(time);
  let total;
  if (endTime && TIME_RE.test(endTime) && mins(endTime) !== start) {
    total = mins(endTime) > start ? mins(endTime) : mins(endTime) + 1440;
  } else {
    total = start + 60;
  }
  const day = addDays(date, Math.floor(total / 1440));
  const m = total % 1440;
  return { date: day, time: `${pad(Math.floor(m / 60))}:${pad(m % 60)}` };
}

export const stamp = (d) =>
  d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''); // 20261215T020600Z

const VTIMEZONE = [
  'BEGIN:VTIMEZONE',
  `TZID:${TZ}`,
  'BEGIN:STANDARD',
  'DTSTART:19700101T000000',
  'TZOFFSETFROM:+0900',
  'TZOFFSETTO:+0900',
  'TZNAME:JST',
  'END:STANDARD',
  'END:VTIMEZONE',
];

// 予定1件 → VEVENT の行。使えない予定（日付が不正など）は null。
export function toVevent(e, { names = {}, alarm = false, now = new Date() } = {}) {
  if (!e || typeof e.id !== 'string' || typeof e.title !== 'string' || !e.title.trim()) return null;
  if (!DATE_RE.test(e.date || '')) return null;
  const timed = TIME_RE.test(e.time || '');
  const { cat, title } = classify(e.title);
  const lines = ['BEGIN:VEVENT', `UID:${e.id}@family-ics-bridge`, `DTSTAMP:${stamp(now)}`];

  if (timed) {
    const end = endOf(e.date, e.time, e.endTime);
    lines.push(`DTSTART;TZID=${TZ}:${compact(e.date)}T${e.time.replace(':', '')}00`);
    lines.push(`DTEND;TZID=${TZ}:${compact(end.date)}T${end.time.replace(':', '')}00`);
  } else {
    lines.push(`DTSTART;VALUE=DATE:${compact(e.date)}`);
    lines.push(`DTEND;VALUE=DATE:${compact(addDays(e.date, 1))}`);
  }

  if (FREQ[e.repeat]) {
    let rule = `RRULE:FREQ=${FREQ[e.repeat]}`;
    if (DATE_RE.test(e.until || '')) {
      // 開始がタイムゾーン付きの場合、UNTIL は UTC で書く（その日の終わり＝日本時間23:59:59）
      rule += timed ? `;UNTIL=${compact(e.until)}T145959Z` : `;UNTIL=${compact(e.until)}`;
    }
    lines.push(rule);
  }

  lines.push(`SUMMARY:${esc(title)}`);
  if (e.place) lines.push(`LOCATION:${esc(e.place)}`);
  const who = (Array.isArray(e.who) ? e.who : []).map((id) => names[id]).filter(Boolean).join('、');
  const desc = [`区分: ${cat}`, who && `対象: ${who}`, e.memo && String(e.memo)].filter(Boolean).join('\n');
  lines.push(`DESCRIPTION:${esc(desc)}`);
  lines.push(`CATEGORIES:${esc(cat)}`);

  if (alarm) {
    // 時刻つきは30分前、終日は当日の朝9時
    lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(title)}`, `TRIGGER:${timed ? '-PT30M' : 'PT9H'}`, 'END:VALARM');
  }
  lines.push('END:VEVENT');
  return lines;
}

// kind: 'private'（仕事だけの予定を除く。プライベートと両方は入る）| 'all'（すべて）
export function buildCalendar(events, members, { kind = 'private', name, alarm = false, now = new Date() } = {}) {
  const names = Object.fromEntries((Array.isArray(members) ? members : []).map((m) => [m.id, m.name]));
  const list = (Array.isArray(events) ? events : [])
    .filter((e) => e && (kind === 'all' || !isWork(e.title)))
    .slice()
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.time || '').localeCompare(String(b.time || '')));

  const calName = name || (kind === 'all' ? '家族カレンダー（仕事＋プライベート）' : '家族カレンダー（プライベート）');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//family-ics-bridge//JA',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${esc(calName)}`,
    `X-WR-TIMEZONE:${TZ}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
    ...VTIMEZONE,
  ];
  for (const e of list) {
    const v = toVevent(e, { names, alarm, now });
    if (v) lines.push(...v);
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}
