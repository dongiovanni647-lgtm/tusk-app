// 予定の「追加だけ」ができる書き込み口の、入力の検証。
// 原本（家族カレンダー）の公開ページが POST /api/events に送っている項目
//   title, date, time, endTime, repeat, until, place, memo, who
// だけを通す。id・createdBy などの余計な項目は 400 で断る（更新・削除はできない）。

export const MAX_BODY = 4096;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const REPEATS = new Set(['', 'daily', 'weekly', 'monthly', 'yearly']);
const ALLOWED = new Set(['title', 'date', 'time', 'endTime', 'repeat', 'until', 'place', 'memo', 'who']);
const LIMITS = { title: 100, place: 100, memo: 500 };
// 改行とタブ以外の制御文字（と、見えない向き制御文字）は受け付けない
// eslint-disable-next-line no-control-regex
const BAD_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/;

export function validDate(s) {
  const m = DATE_RE.exec(String(s));
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 2000 || y > 2100) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

const fail = (error) => ({ ok: false, error });

// who は「メンバーのid」か「メンバーの名前」の配列。原本のメンバー一覧と突き合わせて、idにそろえる。
function resolveWho(who, members) {
  if (!Array.isArray(who)) return fail('who は配列で指定してください（メンバーのidか名前）');
  if (who.length > 10) return fail('who が多すぎます');
  const list = Array.isArray(members) ? members : [];
  const out = [];
  for (const w of who) {
    if (typeof w !== 'string' || !w.trim() || w.length > 40) return fail('who の値が不正です');
    const key = w.trim();
    const byId = list.find((m) => m && m.id === key);
    const byName = list.filter((m) => m && m.name === key);
    if (byId) out.push(byId.id);
    else if (byName.length === 1) out.push(byName[0].id);
    else if (byName.length > 1) return fail(`who「${key}」に当てはまるメンバーが複数います`);
    else return fail(`who「${key}」に当てはまるメンバーがいません`);
  }
  return { ok: true, value: [...new Set(out)] };
}

// input: 受け取ったJSON。members: 原本のメンバー一覧。成功すると、原本へ送る項目だけを返す。
export function validateEvent(input, members) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return fail('JSONオブジェクトで送ってください');
  for (const k of Object.keys(input)) if (!ALLOWED.has(k)) return fail(`使えない項目です: ${k}`);

  const text = (name, { required = false, multiline = false } = {}) => {
    const v = input[name];
    if (v === undefined || v === null || v === '') return required ? fail(`${name} は必須です`) : { ok: true, value: '' };
    if (typeof v !== 'string') return fail(`${name} は文字列で指定してください`);
    const s = multiline ? v.replace(/\r\n?/g, '\n').trim() : v.trim();
    if (!s) return required ? fail(`${name} は必須です`) : { ok: true, value: '' };
    if (s.length > LIMITS[name]) return fail(`${name} は${LIMITS[name]}文字までです`);
    if (BAD_CHARS.test(s) || (!multiline && /[\n\t]/.test(s))) return fail(`${name} に使えない文字が含まれています`);
    return { ok: true, value: s };
  };

  const out = {};
  for (const [name, opts] of [['title', { required: true }], ['place', {}], ['memo', { multiline: true }]]) {
    const r = text(name, opts);
    if (!r.ok) return r;
    out[name] = r.value;
  }

  if (!validDate(input.date)) return fail('date は YYYY-MM-DD の実在する日付（2000〜2100年）で指定してください');
  out.date = input.date;

  for (const name of ['time', 'endTime']) {
    const v = input[name];
    if (v === undefined || v === null || v === '') out[name] = '';
    else if (typeof v === 'string' && TIME_RE.test(v)) out[name] = v;
    else return fail(`${name} は HH:MM（24時間表記）で指定してください`);
  }
  if (out.endTime && !out.time) return fail('endTime を使うときは time も指定してください');

  const rep = input.repeat === undefined || input.repeat === null ? '' : input.repeat;
  if (typeof rep !== 'string' || !REPEATS.has(rep)) return fail('repeat は daily / weekly / monthly / yearly のどれかです');
  out.repeat = rep;

  const until = input.until === undefined || input.until === null ? '' : input.until;
  if (until !== '') {
    if (!rep) return fail('until を使うときは repeat も指定してください');
    if (!validDate(until)) return fail('until は YYYY-MM-DD の実在する日付で指定してください');
    if (until < out.date) return fail('until は date より後の日付にしてください');
  }
  out.until = until;

  const who = resolveWho(input.who === undefined || input.who === null ? [] : input.who, members);
  if (!who.ok) return who;
  out.who = who.value;
  return { ok: true, value: out };
}

// 同じ予定が既にあるか（再送による二重登録を防ぐ）
export function isDuplicate(event, existing) {
  return (Array.isArray(existing) ? existing : []).some(
    (e) => e && e.title === event.title && e.date === event.date && (e.time || '') === event.time && (e.endTime || '') === event.endTime,
  );
}
