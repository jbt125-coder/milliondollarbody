/* Million Dollar Body — prototype app logic (vanilla JS, data stored on the device). */
'use strict';

/* ======================================================================
   Utilities
   ====================================================================== */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v, step = 1) => { const r = Math.round(v / step) * step; return step < 1 ? parseFloat(r.toFixed(2)) : r; };
const fmt = (n) => Math.round(n).toLocaleString('en-US');
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const pad = (n) => String(n).padStart(2, '0');

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MON3 = MONTHS.map((m) => m.slice(0, 3));

const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseKey = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (k, n) => { const d = parseKey(k); d.setDate(d.getDate() + n); return keyOf(d); };
const daysBetween = (a, b) => Math.round((parseKey(b) - parseKey(a)) / 86400000);
const monthKey = (k) => k.slice(0, 7);
const weekStart = (k) => { const d = parseKey(k); const dow = (d.getDay() + 6) % 7; d.setDate(d.getDate() - dow); return keyOf(d); };
const shortDate = (k) => { const d = parseKey(k); return `${MON3[d.getMonth()]} ${d.getDate()}`; };
const longDate = (k) => { const d = parseKey(k); return `${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}`; };
const fullDate = (k) => { const d = parseKey(k); return `${MON3[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`; };

// ?today=YYYY-MM-DD lets you preview the app on another date (handy for testing).
const TODAY_OVERRIDE = (() => { const m = /[?&]today=(\d{4}-\d{2}-\d{2})/.exec(location.search); return m ? m[1] : null; })();
const todayKey = () => TODAY_OVERRIDE || keyOf(new Date());

function seeded(str) { // small deterministic RNG from a string
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return () => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return ((h >>> 0) % 100000) / 100000; };
}

/* ======================================================================
   State & persistence
   ====================================================================== */
const STORE_KEY = 'mdb.v1';
let state = load();

function defaultState() {
  return {
    version: 1,
    profile: null,
    settings: { reportFormat: 'print', seenReports: {} },
    days: {},
    foodHistory: {},
    rewards: { wallet: [], badges: {}, daily: {}, weekly: {} },
    cheatDays: {},
    lastSaved: null,
  };
}

function load() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return defaultState();
    const s = Object.assign(defaultState(), JSON.parse(raw));
    s.settings = Object.assign(defaultState().settings, s.settings);
    s.rewards = Object.assign(defaultState().rewards, s.rewards);
    return s;
  } catch (e) {
    console.warn('Could not load saved data', e);
    return defaultState();
  }
}

function persist() {
  invalidate();
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }
  catch (e) { toast('⚠️ Could not save — storage may be full'); }
}

function day(k, create = true) {
  if (!state.days[k] && create) state.days[k] = { foods: [], water: 0, acts: [], ex: [], weight: null };
  return state.days[k] || { foods: [], water: 0, acts: [], ex: [], weight: null };
}

function hasDayData(d) { return !!(d && (d.foods.length || d.water || d.acts.length || d.ex.length)); }

/* ======================================================================
   Body math (Mifflin-St Jeor BMR, activity multipliers, 3,500 kcal ≈ 1 lb)
   ====================================================================== */
const ACTIVITY_LEVELS = {
  sedentary: { label: 'Mostly sitting', desc: 'Desk job, little walking', mult: 1.2, icon: '🪑' },
  light: { label: 'Lightly active', desc: 'On your feet some of the day', mult: 1.375, icon: '🚶' },
  moderate: { label: 'Active', desc: 'On your feet most of the day', mult: 1.55, icon: '🏃' },
  very: { label: 'Very active', desc: 'Physical job or daily training', mult: 1.725, icon: '🏋️' },
};
const kg = (lb) => lb * 0.453592;
const calFloor = (p) => (p.sex === 'male' ? 1500 : p.sex === 'female' ? 1200 : 1350);

function bmr(p, w) {
  const base = 10 * kg(w) + 6.25 * p.heightIn * 2.54 - 5 * p.age;
  return p.sex === 'male' ? base + 5 : p.sex === 'female' ? base - 161 : base - 78;
}
const tdee = (p, w) => bmr(p, w) * ACTIVITY_LEVELS[p.activity].mult;

function goalMode(p, w = p.startWeight) {
  if (p.goalWeight < w - 0.5) return 'lose';
  if (p.goalWeight > w + 0.5) return 'gain';
  return 'maintain';
}

function planOptions(p) {
  const w = p.startWeight;
  const mode = goalMode(p);
  const diff = Math.abs(w - p.goalWeight);
  const maint = tdee(p, w);
  const paces = mode === 'lose' ? [0.5, 1, 1.5, 2] : mode === 'gain' ? [0.25, 0.5] : [0];
  const names = { 0: 'Maintain', 0.25: 'Lean gain', 0.5: mode === 'gain' ? 'Steady gain' : 'Gentle', 1: 'Steady', 1.5: 'Fast', 2: 'Aggressive' };
  const opts = paces.map((pace) => {
    const raw = mode === 'lose' ? maint - pace * 500 : maint + pace * 500;
    const target = round(Math.max(raw, mode === 'lose' ? calFloor(p) : 0), 10);
    const realPace = mode === 'lose' ? (maint - target) / 500 : pace;
    const ok = mode !== 'lose' || (raw >= calFloor(p) && pace <= Math.max(1, w * 0.01));
    // One maintenance-calorie cheat day each month slows things by about 1/30.
    const weeks = realPace > 0 ? Math.ceil(diff / (realPace * 29 / 30)) : 0;
    return { pace, name: names[pace], target, weeks, ok, goalDate: addDays(todayKey(), weeks * 7) };
  });
  let rec = opts.find((o) => o.pace === (mode === 'gain' ? 0.25 : diff < 10 ? 0.5 : 1));
  if (!rec || !rec.ok) rec = opts.filter((o) => o.ok).pop() || opts[0];
  opts.forEach((o) => { o.recommended = o === rec; });
  return { mode, diff, maint: round(maint, 10), opts };
}

let weighCache = null; // sorted weigh-in day keys; cleared whenever data changes
function invalidate() { weighCache = null; }
function currentWeight(onKey = todayKey()) {
  if (!weighCache) weighCache = Object.keys(state.days).filter((k) => state.days[k].weight).sort();
  let hit = null;
  for (const k of weighCache) { if (k <= onKey) hit = k; else break; }
  return hit ? state.days[hit].weight : state.profile.startWeight;
}

function baseTarget(k) {
  const p = state.profile;
  const w = currentWeight(k);
  const maint = tdee(p, w);
  if (isCheatDay(k)) return round(maint, 10);
  const mode = goalMode(p, w);
  if (mode === 'lose') return round(Math.max(maint - p.pace * 500, calFloor(p)), 10);
  if (mode === 'gain') return round(maint + p.pace * 500, 10);
  return round(maint, 10);
}

function waterTarget(k) {
  const w = currentWeight(k);
  const d = day(k, false);
  const activeMin = d.acts.reduce((s, a) => s + a.minutes, 0);
  return clamp(round(w / 2, 8), 64, 128) + Math.floor(activeMin / 30) * 12;
}

function macroTargets(cal) {
  const split = goalMode(state.profile, currentWeight()) === 'lose' ? [0.30, 0.40, 0.30] : [0.25, 0.45, 0.30];
  return { p: round(cal * split[0] / 4), c: round(cal * split[1] / 4), f: round(cal * split[2] / 9) };
}

const exCalories = (ex, w) => ex.met * kg(w) * ex.min / 60;
const actCalories = (actId, minutes, w) => { const a = ACTIVITIES.find((x) => x.id === actId) || ACTIVITIES[ACTIVITIES.length - 1]; return a.met * kg(w) * minutes / 60; };

function dailyExercises(k) {
  const rnd = seeded('ex' + k);
  const pool = EXERCISES.slice();
  const out = [];
  while (out.length < 3) out.push(pool.splice(Math.floor(rnd() * pool.length), 1)[0]);
  return out;
}

function dayTotals(k) {
  const d = day(k, false);
  const w = currentWeight(k);
  const t = { cal: 0, p: 0, c: 0, f: 0 };
  d.foods.forEach((f) => { t.cal += f.cal; t.p += f.p; t.c += f.c; t.f += f.f; });
  const exList = dailyExercises(k).filter((e) => d.ex.includes(e.id));
  const exBurn = exList.reduce((s, e) => s + exCalories(e, w), 0);
  const actBurn = d.acts.reduce((s, a) => s + a.cal, 0);
  const burned = exBurn + actBurn;
  const activeMin = d.acts.reduce((s, a) => s + a.minutes, 0) + exList.reduce((s, e) => s + e.min, 0);
  const steps = d.acts.reduce((s, a) => s + (a.steps || 0), 0);
  const base = baseTarget(k);
  const bonus = round(burned * 0.5, 5); // eat back half of exercise calories
  return { ...t, burned, activeMin, steps, base, bonus, budget: base + bonus, water: d.water, waterTarget: waterTarget(k), exDone: exList.length };
}

/* ======================================================================
   Grading
   ====================================================================== */
function letter(score) {
  if (score == null) return 'NA';
  return score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 70 ? 'C' : score >= 60 ? 'D' : 'F';
}
const gradeColor = (l) => ({ A: '#16a34a', B: '#65a30d', C: '#ca8a04', D: '#ea580c', F: '#dc2626' }[l] || '#9ca3af');

function scoreDay(k) {
  const d = day(k, false);
  if (!hasDayData(d)) return null;
  const t = dayTotals(k);
  const cheat = isCheatDay(k);
  const s = {};
  if (cheat) s.cal = 100;
  else if (!t.cal) s.cal = 0;
  else { const diff = Math.abs(t.cal / t.budget - 1); s.cal = diff <= 0.1 ? 100 : Math.max(0, 100 - (diff - 0.1) * 250); }
  s.water = Math.min(1, t.water / t.waterTarget) * 100;
  if (t.cal) {
    const pT = macroTargets(t.budget).p;
    const fatPct = (t.f * 9) / Math.max(1, t.cal) * 100;
    s.nut = cheat ? 100 : Math.min(1, t.p / pT) * 70 + 30 * (fatPct <= 40 ? 1 : Math.max(0, 1 - (fatPct - 40) / 20));
  } else s.nut = 0;
  s.act = (t.exDone / 3) * 50 + Math.min(1, t.activeMin / 30) * 50;
  const meals = new Set(d.foods.map((f) => f.meal).filter((m) => m !== 'snack'));
  s.cons = Math.min(1, meals.size / 3) * 100;
  s.overall = s.cal * 0.35 + s.water * 0.2 + s.nut * 0.15 + s.act * 0.2 + s.cons * 0.1;
  return s;
}

/* ======================================================================
   Cheat days — one per month; the app picks a Saturday near mid-month, you can move it
   ====================================================================== */
function defaultCheatDay(mk) {
  const [y, m] = mk.split('-').map(Number);
  const d = new Date(y, m - 1, 15);
  const dow = d.getDay();
  const shift = dow === 6 ? 0 : dow === 0 ? -1 : 6 - dow; // nearest following Saturday (Sun → previous Sat)
  d.setDate(d.getDate() + shift);
  return keyOf(d);
}
const cheatDayFor = (mk) => state.cheatDays[mk] || defaultCheatDay(mk);
const isCheatDay = (k) => cheatDayFor(monthKey(k)) === k;

function nextCheatDay(fromK = todayKey()) {
  let c = cheatDayFor(monthKey(fromK));
  if (c < fromK) { const d = parseKey(fromK); d.setDate(1); d.setMonth(d.getMonth() + 1); c = cheatDayFor(monthKey(keyOf(d))); }
  return c;
}

/* ======================================================================
   Rewards: coupons, streaks, badges
   ====================================================================== */
function streak(fromK = todayKey()) {
  let k = fromK;
  if (!day(k, false).foods.length) k = addDays(k, -1);
  let n = 0;
  while (day(k, false).foods.length) { n++; k = addDays(k, -1); }
  return n;
}

function bestStreak() {
  const keys = Object.keys(state.days).filter((k) => state.days[k].foods.length).sort();
  let best = 0, run = 0, prev = null;
  keys.forEach((k) => { run = prev && addDays(prev, 1) === k ? run + 1 : 1; best = Math.max(best, run); prev = k; });
  return best;
}

function addCoupon(kind, k) {
  const pool = kind === 'weekly' ? WEEKLY_TREATS : DAILY_TREATS;
  const rnd = seeded(kind + k);
  const [name, cal, p, c, f] = pool[Math.floor(rnd() * pool.length)];
  const coupon = { id: uid(), kind, name, cal, p, c, f, earned: k, redeemed: null };
  state.rewards.wallet.unshift(coupon);
  return coupon;
}

function exerciseDaysThisWeek(k = todayKey()) {
  const ws = weekStart(k);
  let n = 0;
  for (let i = 0; i < 7; i++) { const dk = addDays(ws, i); if (day(dk, false).ex.length >= 3) n++; }
  return n;
}

function checkExerciseRewards(k) {
  const earned = [];
  const d = day(k, false);
  if (d.ex.length >= 3 && !state.rewards.daily[k]) {
    const c = addCoupon('daily', k);
    state.rewards.daily[k] = c.id;
    earned.push(c);
  }
  const wk = weekStart(k);
  if (exerciseDaysThisWeek(k) >= 5 && !state.rewards.weekly[wk]) {
    const c = addCoupon('weekly', wk);
    state.rewards.weekly[wk] = c.id;
    earned.push(c);
  }
  return earned;
}

function checkBadges(k = todayKey()) {
  const has = (id) => !!state.rewards.badges[id];
  const got = [];
  const give = (id) => { if (!has(id)) { state.rewards.badges[id] = k; got.push(BADGES.find((b) => b.id === id)); } };
  const days = Object.entries(state.days);
  if (days.some(([, d]) => d.foods.length)) give('first_log');
  if (days.some(([dk, d]) => d.water && d.water >= waterTarget(dk))) give('hydrated');
  const best = bestStreak();
  if (best >= 3) give('streak3');
  if (best >= 7) give('streak7');
  if (best >= 30) give('streak30');
  if (Object.keys(state.rewards.daily).length) give('mover');
  if (Object.keys(state.rewards.weekly).length) give('warrior');
  if (state.rewards.wallet.some((c) => c.redeemed)) give('treat');
  if (days.some(([dk]) => { const s = scoreDay(dk); return s && s.overall >= 90; })) give('straight_a');
  if (days.some(([, d]) => d.weight)) give('weigh_in');
  const p = state.profile;
  const moved = goalMode(p) === 'gain' ? currentWeight() - p.startWeight : p.startWeight - currentWeight();
  if (moved >= 5) give('lb5');
  if (moved >= 10) give('lb10');
  if (days.some(([dk, d]) => isCheatDay(dk) && d.foods.length)) give('balance');
  if (days.some(([, d]) => d.acts.reduce((s, a) => s + (a.steps || 0), 0) >= 10000)) give('steps10k');
  if (goalMode(p) !== 'maintain' && Math.abs(currentWeight() - p.goalWeight) <= 0.5 && days.some(([, d]) => d.weight)) give('goal');
  return got;
}

function afterChange({ k = todayKey(), celebrate = true } = {}) {
  invalidate();
  const coupons = k === todayKey() ? checkExerciseRewards(k) : [];
  const badges = checkBadges(k);
  persist();
  render();
  if (!celebrate) return;
  if (coupons.length) showCelebration(coupons, badges);
  else if (badges.length) toast(`${badges[0].icon} Badge unlocked: ${badges[0].name}`);
}

/* ======================================================================
   Food helpers: lookup, macro estimates, history-based autocomplete
   ====================================================================== */
function guessCategory(name) {
  const n = name.toLowerCase();
  const hit = CATEGORY_KEYWORDS.find(([, re]) => re.test(n));
  return hit ? hit[0] : 'mixed';
}

function estimateMacros(cal, cat) {
  const c = CATEGORIES[cat] || CATEGORIES.mixed;
  return { p: round(cal * c.p / 4), c: round(cal * c.c / 4), f: round(cal * c.f / 9) };
}

function searchFoods(q) {
  q = q.trim().toLowerCase();
  if (q.length < 2) return [];
  const score = (name) => {
    const n = name.toLowerCase();
    if (n.startsWith(q)) return 3;
    if (n.split(/[\s,(&-]+/).some((w) => w.startsWith(q))) return 2;
    if (n.includes(q)) return 1;
    return 0;
  };
  const hist = Object.values(state.foodHistory)
    .map((f) => ({ ...f, hist: true, s: score(f.name) }))
    .filter((f) => f.s)
    .sort((a, b) => b.s - a.s || b.count - a.count || (b.last > a.last ? 1 : -1));
  const seen = new Set(hist.map((f) => f.name.toLowerCase()));
  const db = FOODS.filter((f) => !seen.has(f.name.toLowerCase()))
    .map((f) => ({ ...f, s: score(f.name) }))
    .filter((f) => f.s)
    .sort((a, b) => b.s - a.s || a.name.length - b.name.length);
  return hist.slice(0, 5).concat(db).slice(0, 8);
}

function rememberFood(entry, k) {
  const key = entry.name.trim().toLowerCase();
  const prev = state.foodHistory[key];
  const per = entry.servings || 1;
  state.foodHistory[key] = {
    name: entry.name.trim(), serving: entry.serving || '1 serving', cat: entry.cat,
    cal: round(entry.cal / per), p: round(entry.p / per), c: round(entry.c / per), f: round(entry.f / per),
    count: (prev ? prev.count : 0) + 1, last: k, meal: entry.meal,
  };
}

function recentFoods(meal, limit = 8) {
  return Object.values(state.foodHistory)
    .sort((a, b) => ((b.meal === meal) - (a.meal === meal)) || (b.last > a.last ? 1 : b.last < a.last ? -1 : b.count - a.count))
    .slice(0, limit);
}

const MEALS = [
  { id: 'breakfast', name: 'Breakfast', icon: '🍳' },
  { id: 'lunch', name: 'Lunch', icon: '🥪' },
  { id: 'dinner', name: 'Dinner', icon: '🍝' },
  { id: 'snack', name: 'Snacks', icon: '🍿' },
];
function mealForNow() {
  const h = new Date().getHours();
  return h < 10.5 ? 'breakfast' : h < 15 ? 'lunch' : h < 21 ? 'dinner' : 'snack';
}

/* ======================================================================
   App shell & navigation
   ====================================================================== */
const ui = { tab: 'today', foodDay: todayKey(), moveDay: todayKey(), period: 'week', periodAnchor: todayKey(), setupStep: 0, draft: null };

function setTab(tab) {
  ui.tab = tab;
  $$('#tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  if (tab === 'food') ui.foodDay = ui.foodDay > todayKey() ? todayKey() : ui.foodDay;
  render();
  window.scrollTo(0, 0);
}

function render() {
  const view = $('#view');
  const setupMode = !state.profile || ui.draft;
  document.body.classList.toggle('no-tabs', !!setupMode);
  $('#topbar').hidden = !!setupMode;
  if (setupMode) { view.className = ''; view.innerHTML = renderSetup(); return; }
  view.className = 'view';
  const fn = { today: renderToday, food: renderFood, move: renderMove, rewards: renderRewards, reports: renderReports }[ui.tab];
  view.innerHTML = fn();
}

/* ======================================================================
   Setup / onboarding
   ====================================================================== */
function startSetup(fromSettings) {
  const p = state.profile;
  ui.draft = p ? { ...p, startWeight: currentWeight() } : { name: '', sex: '', age: '', heightFt: '', heightInch: '', startWeight: '', goalWeight: '', activity: 'light', pace: null };
  if (p) { ui.draft.heightFt = Math.floor(p.heightIn / 12); ui.draft.heightInch = p.heightIn % 12; }
  ui.draft.editing = !!fromSettings;
  ui.setupStep = fromSettings ? 1 : 0;
  closeSheet();
  render();
  window.scrollTo(0, 0);
}

function renderSetup() {
  const d = ui.draft || (ui.draft = { name: '', sex: '', age: '', heightFt: '', heightInch: '', startWeight: '', goalWeight: '', activity: 'light', pace: null });
  const dots = `<div class="steps-dots">${[0, 1, 2, 3].map((i) => `<i class="${i === ui.setupStep ? 'on' : ''}"></i>`).join('')}</div>`;
  if (ui.setupStep === 0) {
    return `<div class="setup">
      <div class="setup-hero">
        <img class="logo" src="icons/icon.svg" alt="">
        <h1>Million Dollar Body</h1>
        <p>Track food, water and movement. Earn rewards. Get a report card.</p>
      </div>
      ${dots}
      <div class="card">
        <ul class="feature-list">
          <li><span>🎯</span><div><b>A plan built for you</b><br><span class="muted small">Your daily calories, water goal and a realistic finish date.</span></div></li>
          <li><span>🍎</span><div><b>Fast food logging</b><br><span class="muted small">Type a few letters — it remembers what you ate before.</span></div></li>
          <li><span>👟</span><div><b>Simple daily exercises</b><br><span class="muted small">Finish them to earn healthy treat coupons and badges.</span></div></li>
          <li><span>🎉</span><div><b>A cheat day every month</b><br><span class="muted small">Built into your schedule. Enjoy it!</span></div></li>
          <li><span>📊</span><div><b>Report cards</b><br><span class="muted small">Daily, weekly, monthly, quarterly, half-year and yearly.</span></div></li>
        </ul>
        <button class="btn primary block" data-action="setup-next">Let’s get started</button>
      </div>
      <p class="tiny muted center">Your data stays on this iPhone. Estimates only — not medical advice.</p>
    </div>`;
  }
  if (ui.setupStep === 1) {
    const sexBtn = (v, l) => `<button class="${d.sex === v ? 'on' : ''}" data-action="setup-set" data-field="sex" data-value="${v}">${l}</button>`;
    return `<div class="setup">
      ${dots}
      <h1 class="page-title">About you</h1>
      <div class="card">
        <label class="field"><span>First name (optional)</span><input class="input" data-setup="name" value="${esc(d.name)}" placeholder="e.g. Jordan" autocomplete="given-name"></label>
        <label class="field"><span>Gender (used for calorie math)</span>
          <div class="segmented">${sexBtn('female', 'Female')}${sexBtn('male', 'Male')}${sexBtn('other', 'Other')}</div></label>
        <label class="field"><span>Age</span><div class="suffix-wrap"><input class="input" data-setup="age" inputmode="numeric" value="${esc(d.age)}" placeholder="35"><em>yrs</em></div></label>
        <label class="field"><span>Height</span>
          <div class="input-row">
            <div class="suffix-wrap"><input class="input" data-setup="heightFt" inputmode="numeric" value="${esc(d.heightFt)}" placeholder="5"><em>ft</em></div>
            <div class="suffix-wrap"><input class="input" data-setup="heightInch" inputmode="numeric" value="${esc(d.heightInch)}" placeholder="8"><em>in</em></div>
          </div></label>
        <label class="field"><span>Current weight</span><div class="suffix-wrap"><input class="input" data-setup="startWeight" inputmode="decimal" value="${esc(d.startWeight)}" placeholder="180"><em>lb</em></div></label>
        <p class="error small" id="setup-error" style="color:var(--danger)"></p>
        <div class="btn-row">${d.editing ? '<button class="btn ghost" data-action="setup-cancel">Cancel</button>' : '<button class="btn ghost" data-action="setup-back">Back</button>'}<button class="btn primary" data-action="setup-next">Next</button></div>
      </div>
    </div>`;
  }
  if (ui.setupStep === 2) {
    const acts = Object.entries(ACTIVITY_LEVELS).map(([id, a]) => `
      <button class="choice ${d.activity === id ? 'on' : ''}" data-action="setup-set" data-field="activity" data-value="${id}">
        <span class="big">${a.icon}</span><div><b>${a.label}</b><small>${a.desc}</small></div></button>`).join('');
    return `<div class="setup">
      ${dots}
      <h1 class="page-title">Where do you want to end up?</h1>
      <div class="card">
        <label class="field"><span>Goal weight</span><div class="suffix-wrap"><input class="input" data-setup="goalWeight" inputmode="decimal" value="${esc(d.goalWeight)}" placeholder="160"><em>lb</em></div></label>
        <label class="field"><span>Your normal day (not counting workouts)</span></label>
        <div class="choice-list">${acts}</div>
        <p class="error small" id="setup-error" style="color:var(--danger)"></p>
        <div class="btn-row" style="margin-top:12px"><button class="btn ghost" data-action="setup-back">Back</button><button class="btn primary" data-action="setup-next">See my plan</button></div>
      </div>
    </div>`;
  }
  // Step 3: plan
  const p = draftProfile();
  const plan = planOptions(p);
  if (d.pace == null || !plan.opts.some((o) => o.pace === d.pace && o.ok)) d.pace = plan.opts.find((o) => o.recommended).pace;
  const chosen = plan.opts.find((o) => o.pace === d.pace);
  const verb = plan.mode === 'lose' ? 'lose' : 'gain';
  const opts = plan.opts.map((o) => `
    <button class="choice ${o.pace === d.pace ? 'on' : ''}" ${o.ok ? '' : 'disabled style="opacity:.45"'} data-action="setup-set" data-field="pace" data-value="${o.pace}">
      <div class="grow"><b>${o.name}${o.pace ? ` · ${o.pace} lb/week` : ''}</b>
      <small>${fmt(o.target)} cal/day${o.weeks ? ` · about ${o.weeks} weeks · ${fullDate(o.goalDate)}` : ''}${o.ok ? '' : ' · too aggressive for your size'}</small></div>
      ${o.recommended ? '<span class="tag">SUGGESTED</span>' : ''}</button>`).join('');
  const deficit = plan.maint - chosen.target;
  let tips = '';
  if (plan.mode === 'lose') {
    let sum = 0;
    const picks = [];
    for (const [t, cal] of CUT_SUGGESTIONS) { if (sum >= deficit) break; picks.push([t, cal]); sum += cal; }
    tips = `<div class="card"><h2>How to cut ${fmt(deficit)} calories a day</h2>
      <p class="small muted" style="margin-top:-4px">Pick a few of these easy swaps:</p>
      <ul class="nudges">${picks.map(([t, c]) => `<li><span>✂️</span><div class="grow">${esc(t)}</div><b class="small" style="white-space:nowrap">−${c}</b></li>`).join('')}</ul></div>`;
  }
  const water = clamp(round(p.startWeight / 2, 8), 64, 128);
  return `<div class="setup">
    ${dots}
    <h1 class="page-title">Your plan${d.name ? `, ${esc(d.name)}` : ''}</h1>
    <div class="card">
      ${plan.mode === 'maintain'
        ? `<p>You’re already at your goal. We’ll help you <b>maintain</b> at about <b>${fmt(plan.maint)}</b> calories a day.</p>`
        : `<p style="margin-top:0">To ${verb} <b>${round(plan.diff, 0.1)} lb</b> (${p.startWeight} → ${p.goalWeight} lb), choose a pace. Your body burns about <b>${fmt(plan.maint)}</b> cal/day.</p>
           <div class="choice-list">${opts}</div>`}
      <div class="stats" style="margin-top:14px">
        <div class="stat"><small>Daily calories</small><b>${fmt(chosen.target)}</b></div>
        <div class="stat"><small>Daily water</small><b>${water} oz</b><em> · ${round(water / 8)} glasses</em></div>
        <div class="stat"><small>Goal date</small><b style="font-size:16px">${chosen.weeks ? fullDate(chosen.goalDate) : 'Ongoing'}</b></div>
        <div class="stat"><small>Cheat days</small><b style="font-size:16px">1 per month</b></div>
      </div>
      <p class="tiny muted" style="margin-bottom:0">The timeline includes one maintenance-calorie cheat day each month. Workouts you log add back half their calories.</p>
    </div>
    ${tips}
    <div class="btn-row"><button class="btn ghost" data-action="setup-back">Back</button><button class="btn primary" data-action="setup-finish">${d.editing ? 'Save plan' : 'Start my plan 🚀'}</button></div>
  </div>`;
}

function draftProfile() {
  const d = ui.draft;
  return {
    name: (d.name || '').trim(), sex: d.sex, age: +d.age,
    heightIn: (+d.heightFt || 0) * 12 + (+d.heightInch || 0),
    startWeight: +d.startWeight, goalWeight: +d.goalWeight, activity: d.activity, pace: d.pace ?? 1,
  };
}

function validateSetupStep() {
  const d = ui.draft;
  if (ui.setupStep === 1) {
    if (!d.sex) return 'Please choose a gender option.';
    if (!(+d.age >= 13 && +d.age <= 100)) return 'Please enter an age between 13 and 100.';
    const h = (+d.heightFt || 0) * 12 + (+d.heightInch || 0);
    if (!(h >= 48 && h <= 90)) return 'Please enter your height in feet and inches.';
    if (!(+d.startWeight >= 70 && +d.startWeight <= 700)) return 'Please enter your current weight in pounds.';
  }
  if (ui.setupStep === 2) {
    if (!(+d.goalWeight >= 70 && +d.goalWeight <= 700)) return 'Please enter a goal weight in pounds.';
    const h = (+d.heightFt || 0) * 12 + (+d.heightInch || 0);
    const bmi = (+d.goalWeight / (h * h)) * 703;
    if (bmi < 17) return 'That goal is below a healthy weight for your height. Try a higher goal.';
  }
  return '';
}

function finishSetup() {
  const d = ui.draft;
  const p = draftProfile();
  const existing = state.profile;
  const t = todayKey();
  if (existing) {
    // Keep history; a changed current weight is recorded as today's weigh-in.
    p.startWeight = existing.startWeight;
    p.startDate = existing.startDate;
    if (+d.startWeight !== currentWeight()) day(t).weight = +d.startWeight;
    // Pace was chosen against the new weight.
  } else {
    p.startDate = t;
    day(t).weight = p.startWeight;
  }
  p.planDate = t;
  state.profile = p;
  ui.draft = null;
  ui.tab = 'today';
  afterChange({ celebrate: false });
  window.scrollTo(0, 0);
  toast(existing ? 'Plan updated ✅' : 'Welcome! Your plan is ready 🎯');
}

/* ======================================================================
   Today
   ====================================================================== */
function ringSVG(frac, color, over) {
  const r = 64, c = 2 * Math.PI * r;
  const f = clamp(frac, 0, 1);
  return `<svg viewBox="0 0 150 150"><circle cx="75" cy="75" r="${r}" fill="none" stroke="#edf1ee" stroke-width="13"/>
    <circle cx="75" cy="75" r="${r}" fill="none" stroke="${over ? 'var(--carbs)' : color}" stroke-width="13" stroke-linecap="round"
      stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - f)}"/></svg>`;
}

function macroBars(t) {
  const mt = macroTargets(t.budget);
  const m = (cls, label, v, target) => `<div class="macro"><small>${label}</small><b>${fmt(v)}<span class="muted" style="font-weight:500">/${target}g</span></b>
    <div class="bar ${cls}"><i style="width:${clamp(v / target * 100, 0, 100)}%"></i></div></div>`;
  return `<div class="macros">${m('protein', 'Protein', t.p, mt.p)}${m('carbs', 'Carbs', t.c, mt.c)}${m('fat', 'Fat', t.f, mt.f)}</div>`;
}

function waterCard(k) {
  const t = dayTotals(k);
  const glassesGoal = Math.ceil(t.waterTarget / 8);
  const glasses = Array.from({ length: glassesGoal }, (_, i) => {
    const fill = clamp((t.water - i * 8) / 8, 0, 1);
    return `<span class="glass"><i style="height:${fill * 100}%"></i></span>`;
  }).join('');
  return `<div class="card">
    <h2>💧 Water <span class="sub">${fmt(t.water)} / ${t.waterTarget} oz</span></h2>
    <div class="bar water tall"><i style="width:${clamp(t.water / t.waterTarget * 100, 0, 100)}%"></i></div>
    <div class="glasses">${glasses}</div>
    <div class="btn-row">
      <button class="btn sm" data-action="water" data-oz="8" data-day="${k}">+ 8 oz glass</button>
      <button class="btn sm" data-action="water" data-oz="16" data-day="${k}">+ 16 oz bottle</button>
      <button class="btn sm ghost" data-action="water-custom" data-day="${k}">Other</button>
      ${t.water ? `<button class="btn sm ghost" data-action="water" data-oz="-8" data-day="${k}" aria-label="Remove 8 oz">↩︎</button>` : ''}
    </div>
    <p class="tiny muted" style="margin:8px 0 0">Goal is about half your body weight in ounces, plus 12 oz for every 30 minutes of logged activity.</p>
  </div>`;
}

function exerciseCard(k, compact) {
  const d = day(k, false);
  const list = dailyExercises(k);
  const done = list.filter((e) => d.ex.includes(e.id)).length;
  const isToday = k === todayKey();
  const weekDays = exerciseDaysThisWeek(k);
  const items = list.map((e) => `
    <button class="ex ${d.ex.includes(e.id) ? 'done' : ''}" ${isToday ? `data-action="toggle-ex" data-id="${e.id}"` : 'disabled'}>
      <span class="emoji">${e.icon}</span><div><b>${e.name}</b><small>${e.amount}</small></div><span class="check">✓</span></button>`).join('');
  const msg = done >= 3
    ? (state.rewards.daily[k] ? '🎁 Treat coupon earned! See Rewards.' : 'All done!')
    : isToday ? `Finish all 3 to earn a healthy treat coupon (${done}/3)` : `${done}/3 completed`;
  return `<div class="card">
    <h2>🏅 Daily challenge <span class="sub">${done}/3</span></h2>
    ${items}
    <p class="small" style="margin:4px 0 8px;font-weight:600;color:${done >= 3 ? 'var(--primary)' : 'var(--muted)'}">${msg}</p>
    ${compact ? '' : `<div class="row between small"><span class="muted">Weekly reward: complete the challenge 5 days this week</span><b>${Math.min(weekDays, 5)}/5</b></div>
    <div class="bar gold" style="margin-top:6px"><i style="width:${Math.min(weekDays, 5) / 5 * 100}%"></i></div>`}
  </div>`;
}

function nudges(k) {
  const d = day(k, false);
  const t = dayTotals(k);
  const hour = new Date().getHours();
  const out = [];
  const meals = new Set(d.foods.map((f) => f.meal));
  if (!meals.has('breakfast') && hour >= 9) out.push(['🍳', 'Log breakfast — even “skipped” is useful to know.']);
  if (!meals.has('lunch') && hour >= 14) out.push(['🥪', 'Haven’t logged lunch yet.']);
  if (!meals.has('dinner') && hour >= 20) out.push(['🍝', 'Don’t forget to log dinner.']);
  const waterExpected = t.waterTarget * clamp((hour - 7) / 13, 0, 1);
  if (t.water < waterExpected - 16) out.push(['💧', `You’re about ${round(waterExpected - t.water, 8)} oz behind on water for this time of day.`]);
  const lastW = Object.keys(state.days).filter((dk) => state.days[dk].weight && dk <= k).sort().pop();
  if (!lastW || daysBetween(lastW, k) >= 7) out.push(['⚖️', 'Time for a weigh-in. Morning, before breakfast, is most consistent.']);
  if (t.cal && t.p < macroTargets(t.budget).p * 0.5 && hour >= 15) out.push(['🥚', 'Protein is low today. Add eggs, chicken, Greek yogurt or a shake.']);
  if (t.budget - t.cal < -150 && !isCheatDay(k)) out.push(['🚶', `You’re ${fmt(t.cal - t.budget)} cal over. A 30-minute walk burns about ${fmt(actCalories('brisk', 30, currentWeight()))}.`]);
  const tip = TRACKING_TIPS[seeded('tip' + k)() * TRACKING_TIPS.length | 0];
  out.push(['💡', tip]);
  return out;
}

function pendingReport() {
  if (!state.profile) return null;
  const t = todayKey();
  const checks = ['year', 'half', 'quarter', 'month', 'week'];
  for (const type of checks) {
    const prev = periodRange(type, addDays(periodRange(type, t).start, -1));
    if (prev.end < state.profile.startDate) continue;
    const id = `${type}:${prev.start}`;
    if (state.settings.seenReports[id]) continue;
    let tracked = false;
    for (let k = prev.start; k <= prev.end; k = addDays(k, 1)) if (hasDayData(state.days[k])) { tracked = true; break; }
    if (tracked) return { type, anchor: prev.start, label: prev.label, id };
  }
  return null;
}

function renderToday() {
  const k = todayKey();
  const p = state.profile;
  const t = dayTotals(k);
  const remaining = t.budget - t.cal;
  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const cheat = isCheatDay(k);
  const nextCheat = nextCheatDay(k);
  const daysToCheat = daysBetween(k, nextCheat);
  const rep = pendingReport();
  const w = currentWeight();
  const total = Math.abs(p.startWeight - p.goalWeight) || 1;
  const done = goalMode(p) === 'gain' ? w - p.startWeight : p.startWeight - w;
  const prog = clamp(done / total, 0, 1);
  const score = scoreDay(k);
  const unredeemed = state.rewards.wallet.filter((c) => !c.redeemed).length;

  let banners = '';
  if (cheat) banners += `<div class="banner cheat"><span class="emoji">🎉</span><div><b>It’s your cheat day!</b><span class="small">Enjoy normal food and fun. Your target today is maintenance (${fmt(t.base)} cal). Keep logging — it still counts.</span></div></div>`;
  else if (daysToCheat <= 3) banners += `<div class="banner cheat" data-action="open-cheat"><span class="emoji">🗓️</span><div><b>Cheat day in ${daysToCheat} day${daysToCheat === 1 ? '' : 's'}</b><span class="small">${longDate(nextCheat)} · tap to move it</span></div></div>`;
  if (rep) banners += `<div class="banner report" data-action="open-pending-report" data-type="${rep.type}" data-anchor="${rep.anchor}" data-id="${rep.id}"><span class="emoji">📄</span><div class="grow"><b>Your ${rep.type === 'half' ? 'half-year' : rep.type}ly report card is ready</b><span class="small">${esc(rep.label)} · tap to view</span></div><span>›</span></div>`;
  if (unredeemed) banners += `<div class="banner reward" data-action="tab" data-tab="rewards"><span class="emoji">🎁</span><div class="grow"><b>${unredeemed} treat coupon${unredeemed > 1 ? 's' : ''} in your wallet</b><span class="small">Save them for later or enjoy one today.</span></div><span>›</span></div>`;

  return `
    <div class="row between" style="margin:2px 2px 12px">
      <div><div class="page-title" style="margin:0">${greet}${p.name ? `, ${esc(p.name)}` : ''}</div>
      <div class="muted small">${longDate(k)} · ${esc(MOTIVATION[seeded('m' + k)() * MOTIVATION.length | 0])}</div></div>
      ${score ? `<div class="center"><div class="grade-big g-${letter(score.overall)}" style="width:52px;height:52px;font-size:26px;border-radius:14px">${letter(score.overall)}</div><div class="tiny muted" style="margin-top:2px">so far</div></div>` : ''}
    </div>
    ${banners}
    <div class="card">
      <div class="ring-wrap">
        <div class="ring">${ringSVG(t.cal / t.budget, 'var(--primary-2)', remaining < 0)}
          <div class="center"><b>${fmt(Math.abs(remaining))}</b><small>${remaining >= 0 ? 'cal left' : 'cal over'}</small></div></div>
        <div class="ring-stats">
          <div><span>Daily target</span><b>${fmt(t.base)}</b></div>
          <div><span>+ Exercise (½)</span><b>${fmt(t.bonus)}</b></div>
          <div><span>− Eaten</span><b>${fmt(t.cal)}</b></div>
          <div style="border-top:1px solid var(--line);padding-top:6px"><span>Remaining</span><b style="color:${remaining < 0 ? 'var(--carbs)' : 'var(--primary)'}">${fmt(remaining)}</b></div>
        </div>
      </div>
      ${macroBars(t)}
      <button class="btn primary block" style="margin-top:14px" data-action="add-food" data-day="${k}" data-meal="${mealForNow()}">＋ Log food</button>
    </div>
    ${waterCard(k)}
    ${exerciseCard(k)}
    <div class="card">
      <h2>⚖️ Weight <button class="link-btn" data-action="weigh-in">Log weigh-in</button></h2>
      <div class="row between"><div><b style="font-size:26px">${round(w, 0.1)}</b> <span class="muted">lb</span></div>
        <div class="right small muted" style="text-align:right">Goal <b style="color:var(--ink)">${p.goalWeight} lb</b><br>${goalMode(p, w) === 'maintain' ? 'At goal 🎉' : `${round(Math.abs(w - p.goalWeight), 0.1)} lb to go`}</div></div>
      <div class="bar tall" style="margin-top:10px"><i style="width:${prog * 100}%"></i></div>
      <div class="row between tiny muted" style="margin-top:5px"><span>Start ${p.startWeight} lb</span><span>${round(prog * 100)}% there</span><span>Goal ${p.goalWeight} lb</span></div>
    </div>
    <div class="card">
      <h2>🧭 Tips for today</h2>
      <ul class="nudges">${nudges(k).map(([i, tx]) => `<li><span>${i}</span><div>${esc(tx)}</div></li>`).join('')}</ul>
    </div>`;
}

/* ======================================================================
   Food tab
   ====================================================================== */
function dateNav(k, action) {
  const t = todayKey();
  const label = k === t ? 'Today' : k === addDays(t, -1) ? 'Yesterday' : longDate(k);
  return `<div class="date-nav">
    <button class="round-btn" data-action="${action}" data-dir="-1" aria-label="Previous day">‹</button>
    <div class="label">${label}<small>${fullDate(k)}${isCheatDay(k) ? ' · 🎉 Cheat day' : ''}</small></div>
    <button class="round-btn" data-action="${action}" data-dir="1" ${k >= t ? 'disabled' : ''} aria-label="Next day">›</button></div>`;
}

function renderFood() {
  const k = ui.foodDay;
  const d = day(k, false);
  const t = dayTotals(k);
  const yesterday = day(addDays(k, -1), false);
  const meals = MEALS.map((m) => {
    const items = d.foods.filter((f) => f.meal === m.id);
    const sum = items.reduce((s, f) => s + f.cal, 0);
    const yItems = yesterday.foods.filter((f) => f.meal === m.id);
    const recent = recentFoods(m.id, 6);
    return `<div class="card">
      <div class="meal-head"><h2>${m.icon} ${m.name}</h2><span class="meal-total">${fmt(sum)} cal</span></div>
      ${items.length ? `<ul class="list">${items.map((f) => `
        <li><div class="grow"><div>${f.reward ? '🎁 ' : ''}${esc(f.name)}</div>
          <div class="meta">${f.servings !== 1 ? `${f.servings} × ` : ''}${esc(f.serving || '')} · P ${fmt(f.p)}g · C ${fmt(f.c)}g · F ${fmt(f.f)}g${f.est ? ' · est.' : ''}</div></div>
          <span class="kcal">${fmt(f.cal)}</span>
          <button class="del" data-action="del-food" data-day="${k}" data-id="${f.id}" aria-label="Remove ${esc(f.name)}">✕</button></li>`).join('')}</ul>`
        : `<p class="empty">Nothing logged yet.</p>`}
      ${!items.length && recent.length ? `<div class="chip-row">${recent.map((r) => `<button class="chip" data-action="quick-add" data-day="${k}" data-meal="${m.id}" data-name="${esc(r.name)}">＋ ${esc(r.name)}</button>`).join('')}</div>` : ''}
      <div class="btn-row add-line">
        <button class="btn sm" data-action="add-food" data-day="${k}" data-meal="${m.id}">＋ Add food</button>
        ${!items.length && yItems.length ? `<button class="btn sm ghost" data-action="copy-meal" data-day="${k}" data-meal="${m.id}">↻ Same as yesterday (${fmt(yItems.reduce((s, f) => s + f.cal, 0))})</button>` : ''}
      </div>
    </div>`;
  }).join('');
  return `${dateNav(k, 'food-day')}
    <div class="card">
      <div class="row between"><div><b style="font-size:24px">${fmt(t.cal)}</b> <span class="muted">/ ${fmt(t.budget)} cal</span></div>
        <span class="small" style="font-weight:700;color:${t.budget - t.cal < 0 ? 'var(--carbs)' : 'var(--primary)'}">${t.budget - t.cal >= 0 ? `${fmt(t.budget - t.cal)} left` : `${fmt(t.cal - t.budget)} over`}</span></div>
      <div class="bar tall" style="margin-top:8px"><i style="width:${clamp(t.cal / t.budget * 100, 0, 100)}%;${t.cal > t.budget ? 'background:var(--carbs)' : ''}"></i></div>
      ${macroBars(t)}
    </div>
    ${meals}
    ${waterCard(k)}`;
}

/* Add-food sheet */
let foodDraft = null;

function openFoodSheet(k, meal, prefillName) {
  foodDraft = { day: k, meal: meal || mealForNow(), name: '', serving: '1 serving', servings: 1, calPer: '', cat: 'mixed', p: 0, c: 0, f: 0, manual: false, source: null, base: null };
  openSheet(`
    <div class="sheet-head"><h2>Log food</h2><button class="sheet-close" data-action="close-sheet" aria-label="Close">✕</button></div>
    <div class="segmented" style="margin-bottom:12px">${MEALS.map((m) => `<button data-action="fd-meal" data-meal="${m.id}" class="${m.id === foodDraft.meal ? 'on' : ''}">${m.icon} ${m.name}</button>`).join('')}</div>
    <label class="field ac-wrap"><span>What did you eat?</span>
      <input class="input" id="fd-name" placeholder="Start typing… e.g. chicken" autocomplete="off" autocapitalize="sentences">
      <ul class="ac-list" id="fd-ac" hidden></ul></label>
    <div class="input-row">
      <label class="field"><span>Servings</span>
        <div class="stepper"><button data-action="fd-step" data-d="-0.5">−</button><input class="input" id="fd-servings" inputmode="decimal" value="1"><button data-action="fd-step" data-d="0.5">＋</button></div></label>
    </div>
    <div class="input-row">
      <label class="field"><span>Calories per serving</span><input class="input" id="fd-cal" inputmode="numeric" placeholder="e.g. 350"></label>
      <label class="field"><span>Serving size</span><input class="input" id="fd-serving" placeholder="1 serving"></label>
    </div>
    <label class="field" id="fd-cat-wrap"><span>Food type (for macro estimate)</span>
      <select class="input" id="fd-cat">${Object.entries(CATEGORIES).map(([id, c]) => `<option value="${id}">${c.label}</option>`).join('')}</select></label>
    <div class="macro-preview" id="fd-preview"></div>
    <p class="est-note" id="fd-note"></p>
    <div id="fd-manual" hidden>
      <div class="input-row">
        <label class="field"><span>Protein g</span><input class="input" id="fd-p" inputmode="decimal"></label>
        <label class="field"><span>Carbs g</span><input class="input" id="fd-c" inputmode="decimal"></label>
        <label class="field"><span>Fat g</span><input class="input" id="fd-f" inputmode="decimal"></label>
      </div>
      <p class="tiny muted" style="margin-top:-6px">Per serving. From the nutrition label, if you have it.</p>
    </div>
    <button class="link-btn" data-action="fd-manual" id="fd-manual-btn" style="margin-bottom:10px">I know the exact macros</button>
    <button class="btn primary block" data-action="fd-save" id="fd-save" disabled>Add to ${MEALS.find((m) => m.id === foodDraft.meal).name}</button>
    <div id="fd-recent" style="margin-top:14px"></div>
  `);
  renderFoodRecent();
  const name = $('#fd-name');
  name.addEventListener('input', onFoodNameInput);
  name.addEventListener('keydown', onFoodNameKey);
  name.addEventListener('blur', () => setTimeout(() => { const ac = $('#fd-ac'); if (ac) ac.hidden = true; }, 180));
  $('#fd-cal').addEventListener('input', () => { foodDraft.calPer = $('#fd-cal').value; updateFoodPreview(); });
  $('#fd-servings').addEventListener('input', () => { foodDraft.servings = parseFloat($('#fd-servings').value) || 0; updateFoodPreview(); });
  $('#fd-serving').addEventListener('input', () => { foodDraft.serving = $('#fd-serving').value; });
  $('#fd-cat').addEventListener('change', () => { foodDraft.cat = $('#fd-cat').value; foodDraft.source = null; updateFoodPreview(); });
  ['p', 'c', 'f'].forEach((m) => $('#fd-' + m).addEventListener('input', updateFoodPreview));
  if (prefillName) {
    const hit = searchFoods(prefillName).find((f) => f.name.toLowerCase() === prefillName.toLowerCase());
    if (hit) pickFood(hit);
  } else setTimeout(() => name.focus(), 260);
  updateFoodPreview();
}

function renderFoodRecent() {
  const wrap = $('#fd-recent');
  if (!wrap) return;
  const recent = recentFoods(foodDraft.meal, 10);
  wrap.innerHTML = recent.length
    ? `<h3 class="small muted" style="margin:0 0 6px">Your recent foods — tap to repeat</h3>
       <div class="chip-row" style="flex-wrap:wrap">${recent.map((r) => `<button class="chip" data-action="fd-pick-recent" data-name="${esc(r.name)}">${esc(r.name)} · ${r.cal}</button>`).join('')}</div>`
    : `<p class="tiny muted">Tip: foods you log are remembered. Next time, type a few letters and pick it to repeat.</p>`;
}

let acItems = [];
let acIndex = -1;
function onFoodNameInput() {
  const q = $('#fd-name').value;
  foodDraft.name = q;
  if (foodDraft.source && foodDraft.source.name !== q) { foodDraft.source = null; foodDraft.base = null; foodDraft.cat = guessCategory(q); $('#fd-cat').value = foodDraft.cat; }
  else if (!foodDraft.source) { foodDraft.cat = guessCategory(q); $('#fd-cat').value = foodDraft.cat; }
  acItems = searchFoods(q);
  acIndex = -1;
  const ac = $('#fd-ac');
  if (!acItems.length) { ac.hidden = true; updateFoodPreview(); return; }
  const re = new RegExp(`(${q.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'ig');
  ac.innerHTML = acItems.map((f, i) => `
    <li data-action="fd-pick" data-i="${i}">
      <span class="pill ${f.hist ? '' : 'db'}">${f.hist ? 'Eaten before' : 'Food list'}</span>
      <div class="grow"><div>${esc(f.name).replace(re, '<mark>$1</mark>')}</div>
      <div class="tiny muted">${esc(f.serving)}${f.hist ? ` · last ${shortDate(f.last)} · ${f.count}×` : ''}</div></div>
      <b class="small">${f.cal}</b></li>`).join('');
  ac.hidden = false;
  updateFoodPreview();
}

function onFoodNameKey(e) {
  const ac = $('#fd-ac');
  if (ac.hidden || !acItems.length) { if (e.key === 'Enter') { e.preventDefault(); $('#fd-cal').focus(); } return; }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    acIndex = clamp(acIndex + (e.key === 'ArrowDown' ? 1 : -1), 0, acItems.length - 1);
    $$('li', ac).forEach((li, i) => li.classList.toggle('hl', i === acIndex));
  } else if (e.key === 'Enter') {
    e.preventDefault();
    pickFood(acItems[Math.max(0, acIndex)]);
  }
}

function pickFood(f) {
  foodDraft.name = f.name;
  foodDraft.source = f;
  foodDraft.serving = f.serving;
  foodDraft.calPer = String(f.cal);
  foodDraft.cat = f.cat || guessCategory(f.name);
  foodDraft.base = { cal: f.cal, p: f.p, c: f.c, f: f.f };
  $('#fd-name').value = f.name;
  $('#fd-cal').value = f.cal;
  $('#fd-serving').value = f.serving;
  $('#fd-cat').value = foodDraft.cat;
  $('#fd-ac').hidden = true;
  if (!foodDraft.manual) { $('#fd-p').value = f.p; $('#fd-c').value = f.c; $('#fd-f').value = f.f; }
  updateFoodPreview();
}

function computeDraft() {
  const per = parseFloat(foodDraft.calPer) || 0;
  const n = foodDraft.servings || 0;
  let m;
  let note;
  if (foodDraft.manual) {
    m = { p: parseFloat($('#fd-p').value) || 0, c: parseFloat($('#fd-c').value) || 0, f: parseFloat($('#fd-f').value) || 0 };
    note = 'Using the macros you entered.';
  } else if (foodDraft.base && foodDraft.base.cal) {
    const s = per / foodDraft.base.cal; // calories edited → scale macros proportionally
    m = { p: foodDraft.base.p * s, c: foodDraft.base.c * s, f: foodDraft.base.f * s };
    note = foodDraft.source && foodDraft.source.hist ? 'From the last time you logged this.' : 'Typical values from the built-in food list.';
  } else {
    m = estimateMacros(per, foodDraft.cat);
    note = per ? `Estimated from food type: ${CATEGORIES[foodDraft.cat].label.split(' (')[0].toLowerCase()}.` : '';
  }
  return { cal: round(per * n), p: round(m.p * n), c: round(m.c * n), f: round(m.f * n), note, est: !foodDraft.manual && !(foodDraft.base && foodDraft.base.cal) };
}

function updateFoodPreview() {
  const r = computeDraft();
  $('#fd-preview').innerHTML = `<div><b>${fmt(r.cal)}</b><small>Calories</small></div><div><b style="color:var(--protein)">${r.p}g</b><small>Protein</small></div>
    <div><b style="color:var(--carbs)">${r.c}g</b><small>Carbs</small></div><div><b style="color:var(--fat)">${r.f}g</b><small>Fat</small></div>`;
  $('#fd-note').textContent = r.note;
  $('#fd-cat-wrap').hidden = !!(foodDraft.base && foodDraft.base.cal) || foodDraft.manual;
  $('#fd-save').disabled = !(foodDraft.name.trim() && r.cal >= 0 && foodDraft.calPer !== '' && foodDraft.servings > 0);
}

function saveFoodDraft() {
  const r = computeDraft();
  const entry = {
    id: uid(), meal: foodDraft.meal, name: foodDraft.name.trim(), serving: (foodDraft.serving || '1 serving').trim(),
    servings: foodDraft.servings, cal: r.cal, p: r.p, c: r.c, f: r.f, cat: foodDraft.cat, est: r.est, at: Date.now(),
  };
  day(foodDraft.day).foods.push(entry);
  rememberFood(entry, foodDraft.day);
  const k = foodDraft.day;
  closeSheet();
  afterChange({ k });
  toast(`Added ${entry.name} · ${fmt(entry.cal)} cal`);
}

function quickAdd(k, meal, name) {
  const h = state.foodHistory[name.toLowerCase()];
  if (!h) return openFoodSheet(k, meal, name);
  const entry = { id: uid(), meal, name: h.name, serving: h.serving, servings: 1, cal: h.cal, p: h.p, c: h.c, f: h.f, cat: h.cat, at: Date.now() };
  day(k).foods.push(entry);
  rememberFood(entry, k);
  afterChange({ k });
  toast(`Added ${h.name} · ${fmt(h.cal)} cal`);
}

/* ======================================================================
   Move tab (activity tracker)
   ====================================================================== */
function renderMove() {
  const k = ui.moveDay;
  const d = day(k, false);
  const t = dayTotals(k);
  const week = [];
  const ws = weekStart(k);
  for (let i = 0; i < 7; i++) {
    const dk = addDays(ws, i);
    const tt = dayTotals(dk);
    week.push({ dk, min: tt.activeMin, steps: tt.steps });
  }
  const maxMin = Math.max(30, ...week.map((w) => w.min));
  return `${dateNav(k, 'move-day')}
    <div class="card">
      <div class="stats">
        <div class="stat"><small>Active minutes</small><b>${fmt(t.activeMin)}</b><em> / 30</em></div>
        <div class="stat"><small>Steps logged</small><b>${fmt(t.steps)}</b></div>
        <div class="stat"><small>Calories burned</small><b>${fmt(t.burned)}</b></div>
        <div class="stat"><small>Added to budget</small><b>+${fmt(t.bonus)}</b></div>
      </div>
      <button class="btn primary block" style="margin-top:12px" data-action="add-activity" data-day="${k}">＋ Log activity</button>
    </div>
    ${exerciseCard(k)}
    <div class="card">
      <h2>Activities</h2>
      ${d.acts.length ? `<ul class="list">${d.acts.map((a) => { const def = ACTIVITIES.find((x) => x.id === a.type) || ACTIVITIES[ACTIVITIES.length - 1]; return `
        <li><span class="emoji">${def.icon}</span><div class="grow"><div>${esc(a.label || def.name)}</div>
          <div class="meta">${a.minutes} min${a.steps ? ` · ${fmt(a.steps)} steps${a.stepsEst ? ' (est.)' : ''}` : ''}</div></div>
          <span class="kcal">${fmt(a.cal)} cal</span>
          <button class="del" data-action="del-act" data-day="${k}" data-id="${a.id}" aria-label="Remove">✕</button></li>`; }).join('')}</ul>`
        : '<p class="empty">No activities logged. Walks, workouts, sports and chores all count.</p>'}
    </div>
    <div class="card">
      <h2>This week <span class="sub">active minutes</span></h2>
      <div class="chart-wrap"><div class="mini-chart">${week.map((w) => `<div class="col"><i style="height:${w.min / maxMin * 82}%" class="${w.min ? '' : 'none'}"></i><span>${DOW[parseKey(w.dk).getDay()][0]}</span></div>`).join('')}
        <div class="target" style="bottom:calc(14px + ${30 / maxMin * 82}%)"></div></div></div>
      <p class="tiny muted">Dashed line is the 30-minute daily goal. Total: <b>${fmt(week.reduce((s, w) => s + w.min, 0))} min</b> · ${fmt(week.reduce((s, w) => s + w.steps, 0))} steps.</p>
    </div>`;
}

let actDraft = null;
function openActivitySheet(k) {
  actDraft = { day: k, type: 'walk', minutes: 30, steps: '' };
  const w = currentWeight(k);
  const draw = () => {
    const def = ACTIVITIES.find((a) => a.id === actDraft.type);
    const cal = actCalories(actDraft.type, actDraft.minutes || 0, w);
    const estSteps = def.stepsPerMin ? round((actDraft.minutes || 0) * def.stepsPerMin, 10) : 0;
    $('#act-grid').innerHTML = ACTIVITIES.map((a) => `<button class="choice ${a.id === actDraft.type ? 'on' : ''}" style="padding:10px;flex-direction:column;gap:2px;text-align:center" data-action="act-type" data-id="${a.id}"><span class="big">${a.icon}</span><small style="color:inherit;font-weight:600;font-size:12px">${a.name}</small></button>`).join('');
    $('#act-cal').textContent = fmt(cal);
    $('#act-steps').placeholder = estSteps ? `≈ ${fmt(estSteps)} (estimated)` : 'Optional';
  };
  openSheet(`
    <div class="sheet-head"><h2>Log activity</h2><button class="sheet-close" data-action="close-sheet" aria-label="Close">✕</button></div>
    <div id="act-grid" style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:14px"></div>
    <label class="field"><span>Minutes</span>
      <div class="stepper"><button data-action="act-step" data-d="-5">−</button><input class="input" id="act-min" inputmode="numeric" value="30"><button data-action="act-step" data-d="5">＋</button></div></label>
    <label class="field"><span>Steps (from your watch or pedometer)</span><input class="input" id="act-steps" inputmode="numeric"></label>
    <div class="card row between" style="margin-bottom:12px"><span class="muted">Estimated burn</span><b><span id="act-cal">0</span> cal</b></div>
    <button class="btn primary block" data-action="act-save">Save activity</button>
  `);
  $('#act-min').addEventListener('input', () => { actDraft.minutes = parseInt($('#act-min').value, 10) || 0; draw(); });
  $('#act-steps').addEventListener('input', () => { actDraft.steps = $('#act-steps').value; });
  actDraft.draw = draw;
  draw();
}

function saveActivity() {
  const def = ACTIVITIES.find((a) => a.id === actDraft.type);
  if (!actDraft.minutes) return toast('Enter how many minutes');
  const w = currentWeight(actDraft.day);
  let steps = parseInt(actDraft.steps, 10) || 0;
  let stepsEst = false;
  if (!steps && def.stepsPerMin) { steps = round(actDraft.minutes * def.stepsPerMin, 10); stepsEst = true; }
  day(actDraft.day).acts.push({ id: uid(), type: def.id, minutes: actDraft.minutes, steps, stepsEst, cal: round(actCalories(def.id, actDraft.minutes, w)) });
  const k = actDraft.day;
  closeSheet();
  afterChange({ k });
  toast(`${def.icon} ${def.name} logged`);
}

/* ======================================================================
   Rewards tab
   ====================================================================== */
function renderRewards() {
  const k = todayKey();
  const s = streak(k);
  const avail = state.rewards.wallet.filter((c) => !c.redeemed);
  const used = state.rewards.wallet.filter((c) => c.redeemed).slice(0, 10);
  const nextCheat = nextCheatDay(k);
  const coupon = (c) => `<div class="coupon ${c.kind} ${c.redeemed ? 'used' : ''}">
      <span class="emoji">${c.kind === 'weekly' ? '🏆' : '🎁'}</span>
      <div class="grow"><b>${esc(c.name)}</b><div class="tiny muted">${c.kind === 'weekly' ? 'Weekly reward' : 'Daily reward'} · ${c.cal} cal · earned ${shortDate(c.earned)}${c.redeemed ? ` · enjoyed ${shortDate(c.redeemed)}` : ''}</div></div>
      ${c.redeemed ? '' : `<button class="btn sm gold" data-action="redeem" data-id="${c.id}">Enjoy</button>`}</div>`;
  const badgeCount = Object.keys(state.rewards.badges).length;
  return `<h1 class="page-title">Rewards</h1>
    <div class="card">
      <div class="streak-hero"><span class="flame">${s ? '🔥' : '🕯️'}</span>
        <div><b>${s}</b> <span class="muted">day streak</span><div class="small muted">Best: ${bestStreak()} days · Log food every day to keep it going.</div></div></div>
    </div>
    <div class="card">
      <h2>🎟️ Treat wallet <span class="sub">${avail.length} available</span></h2>
      ${avail.length ? avail.map(coupon).join('') : '<p class="empty">No coupons yet. Finish today’s 3 exercises to earn a healthy treat. Finish the challenge 5 days in a week for a bigger weekly reward.</p>'}
      <p class="tiny muted" style="margin-bottom:0">Coupons never expire — save them for a day you need a pick-me-up. Tapping “Enjoy” adds the treat to today’s snacks.</p>
      ${used.length ? `<details style="margin-top:10px"><summary class="small muted">Enjoyed treats (${used.length})</summary><div style="margin-top:8px">${used.map(coupon).join('')}</div></details>` : ''}
    </div>
    <div class="card">
      <h2>🎉 Cheat day <button class="link-btn" data-action="open-cheat">Move</button></h2>
      <div class="row"><div class="grade-big" style="background:var(--gold);color:#3b2c00;font-size:15px;flex-direction:column;line-height:1.1;text-align:center">${MON3[parseKey(nextCheat).getMonth()]}<br><b style="font-size:26px">${parseKey(nextCheat).getDate()}</b></div>
        <div><b>${nextCheat === k ? 'Today!' : longDate(nextCheat)}</b><div class="small muted">${nextCheat === k ? 'Enjoy normal food and fun today.' : `In ${daysBetween(k, nextCheat)} days.`} Your calorie target is maintenance that day, and it never hurts your grade.</div></div></div>
    </div>
    <div class="card">
      <h2>🏅 Badges <span class="sub">${badgeCount}/${BADGES.length}</span></h2>
      <div class="badges">${BADGES.map((b) => { const got = state.rewards.badges[b.id]; return `<div class="badge ${got ? 'got' : 'locked'}"><span class="icon">${b.icon}</span><b>${b.name}</b><small>${got ? `Earned ${shortDate(got)}` : b.desc}</small></div>`; }).join('')}</div>
    </div>`;
}

function redeem(id) {
  const c = state.rewards.wallet.find((x) => x.id === id);
  if (!c) return;
  openSheet(`
    <div class="celebrate"><span class="burst">${c.kind === 'weekly' ? '🏆' : '🎁'}</span><h2>Enjoy your treat!</h2>
    <p><b>${esc(c.name)}</b><br><span class="muted">${c.cal} cal · P ${c.p}g · C ${c.c}g · F ${c.f}g</span></p></div>
    <p class="small muted center">We’ll add it to today’s snacks so your numbers stay honest.</p>
    <div class="btn-row"><button class="btn ghost" data-action="close-sheet">Save for later</button><button class="btn gold" data-action="redeem-confirm" data-id="${c.id}">Enjoy it now</button></div>`);
}

function redeemConfirm(id) {
  const c = state.rewards.wallet.find((x) => x.id === id);
  const k = todayKey();
  c.redeemed = k;
  day(k).foods.push({ id: uid(), meal: 'snack', name: c.name, serving: 'reward treat', servings: 1, cal: c.cal, p: c.p, c: c.c, f: c.f, cat: 'sweet', reward: true, at: Date.now() });
  closeSheet();
  afterChange();
  toast('Treat added to today’s snacks 😋');
}

function showCelebration(coupons, badges) {
  openSheet(`
    <div class="celebrate"><span class="burst">${coupons.some((c) => c.kind === 'weekly') ? '🏆' : '🎉'}</span>
      <h2>${coupons.some((c) => c.kind === 'weekly') ? 'Weekly reward unlocked!' : 'Daily challenge complete!'}</h2>
      <p class="muted">You earned:</p></div>
    ${coupons.map((c) => `<div class="coupon ${c.kind}"><span class="emoji">${c.kind === 'weekly' ? '🏆' : '🎁'}</span><div class="grow"><b>${esc(c.name)}</b><div class="tiny muted">${c.cal} cal · saved in your wallet</div></div></div>`).join('')}
    ${badges.map((b) => `<div class="coupon" style="border-style:solid"><span class="emoji">${b.icon}</span><div class="grow"><b>Badge: ${b.name}</b><div class="tiny muted">${b.desc}</div></div></div>`).join('')}
    <div class="btn-row" style="margin-top:10px"><button class="btn ghost" data-action="close-sheet">Save for later</button><button class="btn primary" data-action="tab" data-tab="rewards">See wallet</button></div>`);
}

function openCheatPicker() {
  const t = todayKey();
  const mk = monthKey(nextCheatDay(t));
  const [y, m] = mk.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  const daysIn = new Date(y, m, 0).getDate();
  const current = cheatDayFor(mk);
  let cells = DOW.map((d) => `<div class="dow">${d[0]}</div>`).join('');
  for (let i = 0; i < first.getDay(); i++) cells += '<div></div>';
  for (let dd = 1; dd <= daysIn; dd++) {
    const k = `${mk}-${pad(dd)}`;
    cells += `<button class="${k === current ? 'cheat' : ''} ${k === t ? 'today' : ''}" ${k < t ? 'disabled' : ''} data-action="set-cheat" data-day="${k}">${dd}</button>`;
  }
  openSheet(`
    <div class="sheet-head"><h2>Cheat day · ${MONTHS[m - 1]}</h2><button class="sheet-close" data-action="close-sheet" aria-label="Close">✕</button></div>
    <p class="small muted" style="margin-top:0">One cheat day per month. We picked a Saturday mid-month — tap any upcoming day to move it.</p>
    <div class="card"><div class="cal">${cells}</div></div>
    <button class="btn ghost block" data-action="reset-cheat" data-month="${mk}">Use suggested day (${shortDate(defaultCheatDay(mk))})</button>`);
}

/* ======================================================================
   Reports
   ====================================================================== */
const PERIODS = [['day', 'Day'], ['week', 'Week'], ['month', 'Month'], ['quarter', 'Quarter'], ['half', 'Half'], ['year', 'Year']];

function periodRange(type, k) {
  const d = parseKey(k);
  const y = d.getFullYear(), m = d.getMonth();
  if (type === 'day') return { start: k, end: k, label: `${longDate(k)}, ${y}` };
  if (type === 'week') { const s = weekStart(k); const e = addDays(s, 6); return { start: s, end: e, label: `Week of ${shortDate(s)} – ${shortDate(e)}, ${parseKey(e).getFullYear()}` }; }
  if (type === 'month') return { start: keyOf(new Date(y, m, 1)), end: keyOf(new Date(y, m + 1, 0)), label: `${MONTHS[m]} ${y}` };
  if (type === 'quarter') { const q = Math.floor(m / 3); return { start: keyOf(new Date(y, q * 3, 1)), end: keyOf(new Date(y, q * 3 + 3, 0)), label: `Q${q + 1} ${y} (${MON3[q * 3]}–${MON3[q * 3 + 2]})` }; }
  if (type === 'half') { const h = m < 6 ? 0 : 1; return { start: keyOf(new Date(y, h * 6, 1)), end: keyOf(new Date(y, h * 6 + 6, 0)), label: `${h ? 'Second' : 'First'} half ${y} (${h ? 'Jul–Dec' : 'Jan–Jun'})` }; }
  return { start: `${y}-01-01`, end: `${y}-12-31`, label: `${y}` };
}

function shiftPeriod(type, k, dir) {
  const r = periodRange(type, k);
  return dir < 0 ? addDays(r.start, -1) : addDays(r.end, 1);
}

function buildReport(type, anchor) {
  const range = periodRange(type, anchor);
  const t = todayKey();
  const p = state.profile;
  const from = range.start < p.startDate ? p.startDate : range.start;
  // Today is still in progress, so multi-day reports stop at yesterday (the Day report still shows today).
  const to = type === 'day' ? (range.end > t ? t : range.end) : (range.end >= t ? addDays(t, -1) : range.end);
  const rows = [];
  for (let k = from; k <= to; k = addDays(k, 1)) {
    const tt = dayTotals(k);
    const s = scoreDay(k);
    rows.push({ k, t: tt, s, cheat: isCheatDay(k), d: day(k, false) });
  }
  const tracked = rows.filter((r) => r.s);
  const avg = (fn, list = tracked) => (list.length ? list.reduce((a, r) => a + fn(r), 0) / list.length : 0);
  const subj = {};
  if (tracked.length) {
    ['cal', 'water', 'nut', 'act'].forEach((s) => { subj[s] = avg((r) => r.s[s]); });
    subj.cons = (tracked.length / Math.max(1, rows.length)) * 60 + avg((r) => r.s.cons) * 0.4;
    subj.overall = subj.cal * 0.35 + subj.water * 0.2 + subj.nut * 0.15 + subj.act * 0.2 + subj.cons * 0.1;
  }
  const weighIns = rows.filter((r) => r.d.weight).map((r) => ({ k: r.k, w: r.d.weight }));
  const ate = tracked.filter((r) => r.t.cal);
  const sum = (fn, list = rows) => list.reduce((a, r) => a + fn(r), 0);
  const rep = {
    type, range, from, to, rows, tracked, subj,
    overall: tracked.length ? subj.overall : null,
    days: rows.length,
    avgCal: avg((r) => r.t.cal, ate), avgBudget: avg((r) => r.t.budget, ate),
    avgP: avg((r) => r.t.p, ate), avgC: avg((r) => r.t.c, ate), avgF: avg((r) => r.t.f, ate),
    avgWater: avg((r) => r.t.water), waterTarget: avg((r) => r.t.waterTarget),
    activeMin: sum((r) => r.t.activeMin), steps: sum((r) => r.t.steps), burned: sum((r) => r.t.burned),
    exDays: rows.filter((r) => r.d.ex.length >= 3).length,
    cheatDays: rows.filter((r) => r.cheat).map((r) => r.k),
    weighIns,
    startW: weighIns.length ? weighIns[0].w : null,
    endW: weighIns.length ? weighIns[weighIns.length - 1].w : null,
    coupons: state.rewards.wallet.filter((c) => c.earned >= range.start && c.earned <= range.end),
    badges: BADGES.filter((b) => state.rewards.badges[b.id] && state.rewards.badges[b.id] >= range.start && state.rewards.badges[b.id] <= range.end),
    best: tracked.slice().sort((a, b) => b.s.overall - a.s.overall)[0] || null,
    future: range.start > t,
    beforeStart: range.end < p.startDate,
  };
  // Per-month breakdown for long periods
  if (['quarter', 'half', 'year'].includes(type)) {
    const months = {};
    rows.forEach((r) => { (months[monthKey(r.k)] ||= []).push(r); });
    rep.months = Object.entries(months).map(([mk, list]) => {
      const tr = list.filter((r) => r.s);
      const a = (fn, l = tr) => (l.length ? l.reduce((x, r) => x + fn(r), 0) / l.length : 0);
      const ws = list.filter((r) => r.d.weight);
      const sc = tr.length ? a((r) => r.s.overall) : null;
      return { mk, label: MONTHS[+mk.slice(5) - 1], days: list.length, tracked: tr.length, cal: a((r) => r.t.cal, tr.filter((r) => r.t.cal)), water: a((r) => r.t.water), min: list.reduce((x, r) => x + r.t.activeMin, 0), weight: ws.length ? ws[ws.length - 1].d.weight : null, score: sc };
    });
  }
  rep.comments = coachComments(rep);
  return rep;
}

function coachComments(rep) {
  if (!rep.tracked.length) return ['No tracking yet in this period. Log meals and water to get graded.'];
  const c = [];
  const s = rep.subj;
  const names = { cal: 'Calories', water: 'Hydration', nut: 'Nutrition', act: 'Activity', cons: 'Consistency' };
  const sorted = Object.keys(names).sort((a, b) => s[b] - s[a]);
  c.push(`Strongest subject: ${names[sorted[0]]} (${letter(s[sorted[0]])}). Keep it up!`);
  const weak = sorted[sorted.length - 1];
  const advice = {
    cal: rep.avgCal > rep.avgBudget ? `You averaged ${fmt(rep.avgCal - rep.avgBudget)} cal over budget. Try one swap a day, like water instead of soda.` : `You averaged ${fmt(rep.avgBudget - rep.avgCal)} cal under budget. Eating too little can backfire — add a protein snack.`,
    water: `Water averaged ${fmt(rep.avgWater)} of ${fmt(rep.waterTarget)} oz. Keep a bottle in sight and drink one glass with every meal.`,
    nut: `Protein averaged ${fmt(rep.avgP)}g. Add a palm-sized protein to each meal (eggs, chicken, fish, Greek yogurt, beans).`,
    act: `You completed the daily challenge on ${rep.exDays} of ${rep.days} days. Try doing it right after breakfast so it’s done early.`,
    cons: `You tracked ${rep.tracked.length} of ${rep.days} days. Logging right after you eat makes it a 10-second habit.`,
  };
  if (s[weak] < 90) c.push(`Focus next: ${names[weak]}. ${advice[weak]}`);
  if (rep.startW != null && rep.endW != null && rep.weighIns.length > 1) {
    const ch = round(rep.endW - rep.startW, 0.1);
    c.push(`Weight ${ch < 0 ? 'down' : ch > 0 ? 'up' : 'steady'} ${Math.abs(ch)} lb this period (${rep.startW} → ${rep.endW} lb).`);
  } else c.push('Log a weigh-in at least once a week so your report can show your progress.');
  if (rep.cheatDays.length) c.push(`Cheat day${rep.cheatDays.length > 1 ? 's' : ''}: ${rep.cheatDays.map(shortDate).join(', ')}. Balance is part of the plan.`);
  return c;
}

function renderReports() {
  const rep = buildReport(ui.period, ui.periodAnchor);
  const t = todayKey();
  const nextAnchor = shiftPeriod(ui.period, ui.periodAnchor, 1);
  const canNext = nextAnchor <= t;
  const canPrev = periodRange(ui.period, ui.periodAnchor).start > state.profile.startDate;
  const l = letter(rep.overall);
  const names = [['cal', 'Calories'], ['water', 'Hydration'], ['nut', 'Nutrition'], ['act', 'Activity'], ['cons', 'Consistency']];
  let chart = '';
  if (rep.tracked.length && ['week', 'month'].includes(ui.period)) {
    const maxV = Math.max(...rep.rows.map((r) => Math.max(r.t.cal, r.t.budget)), 1);
    const avgBudget = rep.rows.reduce((s, r) => s + r.t.budget, 0) / rep.rows.length;
    chart = `<div class="card"><h2>Calories by day</h2><div class="chart-wrap"><div class="mini-chart">
      ${rep.rows.map((r) => `<div class="col"><i class="${!r.t.cal ? 'none' : r.cheat ? 'cheat' : r.t.cal > r.t.budget * 1.1 ? 'over' : ''}" style="height:${r.t.cal / maxV * 82}%"></i><span>${ui.period === 'week' ? DOW[parseKey(r.k).getDay()][0] : (parseKey(r.k).getDate() % 5 === 1 ? parseKey(r.k).getDate() : '')}</span></div>`).join('')}
      <div class="target" style="bottom:calc(14px + ${avgBudget / maxV * 82}%)"></div></div></div>
      <div class="legend"><span><i style="background:var(--primary-2)"></i>On target</span><span><i style="background:var(--carbs)"></i>Over by 10%+</span><span><i style="background:var(--gold)"></i>Cheat day</span><span><i style="background:#94a3b8;height:2px"></i>Budget</span></div></div>`;
  }
  if (rep.months && rep.tracked.length) {
    chart = `<div class="card"><h2>By month</h2>${rep.months.map((m) => `<div class="subject"><span>${m.label}</span><span class="muted small">${m.tracked}/${m.days} days · ${fmt(m.cal)} cal avg</span><span class="letter" style="background:${gradeColor(letter(m.score))}">${letter(m.score) === 'NA' ? '–' : letter(m.score)}</span></div>`).join('')}</div>`;
  }
  const fmtLabel = state.settings.reportFormat === 'pdf' ? '📄 Create PDF report card' : '📄 Open printable report card';
  return `<h1 class="page-title">Report cards</h1>
    <div class="segmented scroll" style="margin-bottom:12px">${PERIODS.map(([id, n]) => `<button class="${ui.period === id ? 'on' : ''}" data-action="period" data-p="${id}">${n}</button>`).join('')}</div>
    <div class="date-nav">
      <button class="round-btn" data-action="period-shift" data-dir="-1" ${canPrev ? '' : 'disabled'} aria-label="Previous">‹</button>
      <div class="label">${esc(rep.range.label)}<small>${rep.range.end >= t && rep.range.start <= t && ui.period !== 'day' ? 'In progress' : 'Final'}</small></div>
      <button class="round-btn" data-action="period-shift" data-dir="1" ${canNext ? '' : 'disabled'} aria-label="Next">›</button></div>
    <div class="card">
      <div class="row" style="gap:14px"><div class="grade-big g-${l}">${l === 'NA' ? '—' : l}</div>
        <div class="grow"><b style="font-size:17px">${rep.tracked.length ? `Overall score ${round(rep.overall)}` : 'Not graded yet'}</b>
        <div class="small muted">${rep.tracked.length} of ${rep.days} day${rep.days === 1 ? '' : 's'} tracked${rep.cheatDays.length ? ` · ${rep.cheatDays.length} cheat day` : ''}</div></div></div>
      <div class="hr"></div>
      ${names.map(([id, n]) => { const sl = rep.tracked.length ? letter(rep.subj[id]) : 'NA'; return `<div class="subject"><span>${n}</span><span class="letter" style="background:${gradeColor(sl)}">${sl === 'NA' ? '–' : sl}</span></div>`; }).join('')}
    </div>
    ${chart}
    <div class="card"><div class="stats">
      <div class="stat"><small>Avg calories</small><b>${fmt(rep.avgCal)}</b><em> / ${fmt(rep.avgBudget)}</em></div>
      <div class="stat"><small>Avg water</small><b>${fmt(rep.avgWater)}</b><em> oz</em></div>
      <div class="stat"><small>Active minutes</small><b>${fmt(rep.activeMin)}</b></div>
      <div class="stat"><small>Weight change</small><b>${rep.weighIns.length > 1 ? `${rep.endW - rep.startW > 0 ? '+' : ''}${round(rep.endW - rep.startW, 0.1)}` : '—'}</b><em> lb</em></div>
    </div></div>
    <button class="btn primary block" data-action="open-report" ${rep.days ? '' : 'disabled'}>${fmtLabel}</button>
    <p class="tiny muted center">Change printable page / PDF in ⚙️ Settings. Reports for past weeks, months, quarters and years are kept automatically.</p>`;
}

function reportDocHTML(rep) {
  const p = state.profile;
  const l = letter(rep.overall);
  const names = [['cal', 'Calories', 'Staying within your daily calorie budget'], ['water', 'Hydration', 'Reaching your water goal'], ['nut', 'Nutrition', 'Enough protein, balanced fat'], ['act', 'Activity', 'Daily challenge + 30 active minutes'], ['cons', 'Consistency', 'Tracking days and meals']];
  const letterCell = (s) => { const x = s == null ? 'NA' : letter(s); return `<span class="letter" style="background:${gradeColor(x)}">${x === 'NA' ? '–' : x}</span>`; };
  let detail = '';
  if (rep.type === 'day') {
    const r = rep.rows[0];
    if (r) {
      detail = `<h2>Food log</h2><table><tr><th>Meal</th><th>Food</th><th class="num">Cal</th><th class="num">P</th><th class="num">C</th><th class="num">F</th></tr>
        ${r.d.foods.map((f) => `<tr><td>${MEALS.find((m) => m.id === f.meal).name}</td><td>${esc(f.name)}${f.servings !== 1 ? ` × ${f.servings}` : ''}</td><td class="num">${fmt(f.cal)}</td><td class="num">${fmt(f.p)}</td><td class="num">${fmt(f.c)}</td><td class="num">${fmt(f.f)}</td></tr>`).join('') || '<tr><td colspan="6">No food logged.</td></tr>'}
        <tr><th colspan="2">Total (budget ${fmt(r.t.budget)})</th><th class="num">${fmt(r.t.cal)}</th><th class="num">${fmt(r.t.p)}</th><th class="num">${fmt(r.t.c)}</th><th class="num">${fmt(r.t.f)}</th></tr></table>
        <h2>Activity</h2><table><tr><th>Activity</th><th class="num">Minutes</th><th class="num">Steps</th><th class="num">Cal burned</th></tr>
        ${dailyExercises(r.k).filter((e) => r.d.ex.includes(e.id)).map((e) => `<tr><td>${e.name} (${e.amount})</td><td class="num">${e.min}</td><td class="num">–</td><td class="num">${fmt(exCalories(e, currentWeight(r.k)))}</td></tr>`).join('')}
        ${r.d.acts.map((a) => `<tr><td>${(ACTIVITIES.find((x) => x.id === a.type) || {}).name}</td><td class="num">${a.minutes}</td><td class="num">${a.steps ? fmt(a.steps) : '–'}</td><td class="num">${fmt(a.cal)}</td></tr>`).join('')}
        ${!r.d.acts.length && !r.d.ex.length ? '<tr><td colspan="4">No activity logged.</td></tr>' : ''}</table>`;
    }
  } else if (rep.months) {
    detail = `<h2>Monthly breakdown</h2><table><tr><th>Month</th><th class="num">Days tracked</th><th class="num">Avg cal</th><th class="num">Avg water</th><th class="num">Active min</th><th class="num">Weight</th><th class="num">Grade</th></tr>
      ${rep.months.map((m) => `<tr><td>${m.label}</td><td class="num">${m.tracked}/${m.days}</td><td class="num">${m.cal ? fmt(m.cal) : '–'}</td><td class="num">${fmt(m.water)} oz</td><td class="num">${fmt(m.min)}</td><td class="num">${m.weight ?? '–'}</td><td class="num">${letterCell(m.score)}</td></tr>`).join('')}</table>`;
  } else {
    detail = `<h2>Daily breakdown</h2><table><tr><th>Day</th><th class="num">Cal / budget</th><th class="num">P/C/F g</th><th class="num">Water</th><th class="num">Active</th><th class="num">Grade</th></tr>
      ${rep.rows.map((r) => `<tr><td>${DOW[parseKey(r.k).getDay()]} ${shortDate(r.k)}${r.cheat ? ' 🎉' : ''}${r.d.weight ? `<br><span style="color:#666">⚖️ ${r.d.weight} lb</span>` : ''}</td><td class="num">${r.t.cal ? fmt(r.t.cal) : '–'} / ${fmt(r.t.budget)}</td><td class="num">${r.t.cal ? `${fmt(r.t.p)}/${fmt(r.t.c)}/${fmt(r.t.f)}` : '–'}</td><td class="num">${fmt(r.t.water)} oz</td><td class="num">${fmt(r.t.activeMin)} min</td><td class="num">${letterCell(r.s ? r.s.overall : null)}</td></tr>`).join('')}</table>`;
  }
  const macroPct = rep.avgCal ? [rep.avgP * 4, rep.avgC * 4, rep.avgF * 9].map((v) => round(v / rep.avgCal * 100)) : [0, 0, 0];
  const titleType = { day: 'Daily', week: 'Weekly', month: 'Monthly', quarter: 'Quarterly', half: 'Half-Year', year: 'Yearly' }[rep.type];
  return `
    <div class="rd-head">
      <div><h1>💰 Million Dollar Body</h1>
        <div style="font-size:16px;font-weight:800;margin-top:2px">${titleType} Report Card</div>
        <div class="rd-sub">${esc(rep.range.label)}${p.name ? ` · ${esc(p.name)}` : ''}<br>Generated ${fullDate(todayKey())} · ${rep.tracked.length} of ${rep.days} days tracked</div></div>
      <div class="rd-grade"><div class="grade-big g-${l}">${l === 'NA' ? '–' : l}</div><small>Overall${rep.overall != null ? ` · ${round(rep.overall)}` : ''}</small></div>
    </div>
    <div class="rd-kpis">
      <div><small>Avg calories</small><b>${fmt(rep.avgCal)}</b> <span style="color:#666">/ ${fmt(rep.avgBudget)}</span></div>
      <div><small>Avg water</small><b>${fmt(rep.avgWater)} oz</b> <span style="color:#666">/ ${fmt(rep.waterTarget)}</span></div>
      <div><small>Weight</small><b>${rep.endW ?? round(currentWeight(rep.to), 0.1)} lb</b>${rep.weighIns.length > 1 ? ` <span style="color:#666">(${rep.endW - rep.startW > 0 ? '+' : ''}${round(rep.endW - rep.startW, 0.1)})</span>` : ''}</div>
      <div><small>Active minutes</small><b>${fmt(rep.activeMin)}</b></div>
      <div><small>Steps logged</small><b>${fmt(rep.steps)}</b></div>
      <div><small>Calories burned</small><b>${fmt(rep.burned)}</b></div>
    </div>
    <h2>Subjects</h2>
    <table><tr><th>Subject</th><th>What it measures</th><th class="num">Score</th><th class="num">Grade</th></tr>
      ${names.map(([id, n, what]) => `<tr><td><b>${n}</b></td><td>${what}</td><td class="num">${rep.tracked.length ? round(rep.subj[id]) : '–'}</td><td class="num">${letterCell(rep.tracked.length ? rep.subj[id] : null)}</td></tr>`).join('')}</table>
    <h2>Nutrition (daily average, estimated)</h2>
    <table><tr><th></th><th class="num">Protein</th><th class="num">Carbs</th><th class="num">Fat</th></tr>
      <tr><td>Grams</td><td class="num">${fmt(rep.avgP)} g</td><td class="num">${fmt(rep.avgC)} g</td><td class="num">${fmt(rep.avgF)} g</td></tr>
      <tr><td>% of calories</td><td class="num">${macroPct[0]}%</td><td class="num">${macroPct[1]}%</td><td class="num">${macroPct[2]}%</td></tr>
      <tr><td>Target</td><td class="num">${fmt(macroTargets(rep.avgBudget || baseTarget(rep.to)).p)} g</td><td class="num">${fmt(macroTargets(rep.avgBudget || baseTarget(rep.to)).c)} g</td><td class="num">${fmt(macroTargets(rep.avgBudget || baseTarget(rep.to)).f)} g</td></tr></table>
    ${detail}
    <h2>Rewards & highlights</h2>
    <table>
      <tr><td>Daily challenge completed</td><td class="num">${rep.exDays} day${rep.exDays === 1 ? '' : 's'}</td></tr>
      <tr><td>Treat coupons earned</td><td class="num">${rep.coupons.length ? rep.coupons.map((c) => esc(c.name)).join(', ') : 'None'}</td></tr>
      <tr><td>Badges unlocked</td><td class="num">${rep.badges.length ? rep.badges.map((b) => `${b.icon} ${b.name}`).join(', ') : 'None'}</td></tr>
      <tr><td>Best day</td><td class="num">${rep.best ? `${longDate(rep.best.k)} (${letter(rep.best.s.overall)})` : '–'}</td></tr>
      <tr><td>Cheat days</td><td class="num">${rep.cheatDays.length ? rep.cheatDays.map(shortDate).join(', ') : 'None'}</td></tr>
    </table>
    <h2>Coach’s comments</h2>
    <div class="rd-comments"><ul>${rep.comments.map((c) => `<li>${esc(c)}</li>`).join('')}</ul></div>
    <div class="rd-foot">Calories, macros and calories burned are estimates for motivation and are not medical advice.<br>Million Dollar Body · Plan: ${fmt(baseTarget(rep.to))} cal/day · Goal ${p.goalWeight} lb</div>`;
}

function openReport(type, anchor) {
  const rep = buildReport(type, anchor);
  state.settings.seenReports[`${type}:${rep.range.start}`] = todayKey();
  persist();
  if (state.settings.reportFormat === 'pdf') return makePDF(rep);
  $('#report-doc').innerHTML = reportDocHTML(rep);
  $('#report-overlay').hidden = false;
  $('#report-overlay').scrollTop = 0;
  document.body.style.overflow = 'hidden';
}

function closeReport() {
  $('#report-overlay').hidden = true;
  document.body.style.overflow = '';
}

function printReport() {
  document.body.classList.add('printing');
  setTimeout(() => { window.print(); setTimeout(() => document.body.classList.remove('printing'), 500); }, 50);
}

/* PDF (optional, set in Settings). Opened in the viewer or Share sheet, never saved automatically. */
let jsPDFPromise = null;
function loadJsPDF() {
  if (window.jspdf) return Promise.resolve(window.jspdf.jsPDF);
  if (!jsPDFPromise) {
    jsPDFPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'vendor/jspdf.umd.min.js';
      s.onload = () => resolve(window.jspdf.jsPDF);
      s.onerror = () => { jsPDFPromise = null; reject(new Error('PDF library failed to load')); };
      document.head.appendChild(s);
    });
  }
  return jsPDFPromise;
}

async function makePDF(rep) {
  toast('Creating PDF…');
  let JsPDF;
  try { JsPDF = await loadJsPDF(); } catch (e) { toast('Could not load the PDF tool. Showing the printable page instead.'); state.settings.reportFormat = 'print'; return openReport(rep.type, rep.range.start); }
  const doc = new JsPDF({ unit: 'pt', format: 'letter' });
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 40;
  let y = M;
  const green = [15, 122, 67];
  const ensure = (h) => { if (y + h > H - M) { doc.addPage(); y = M; } };
  // Built-in PDF fonts only cover Latin-1, so swap arrows and drop emoji.
  const safe = (s) => String(s).replace(/→/g, 'to').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/[^\x20-\xFF•·]/g, '').trim();
  const text = (s, x, opts = {}) => { doc.setFont('helvetica', opts.bold ? 'bold' : 'normal'); doc.setFontSize(opts.size || 10); doc.setTextColor(...(opts.color || [20, 20, 20])); doc.text(safe(s), x, y, opts.align ? { align: opts.align } : undefined); };
  const heading = (s) => { ensure(30); y += 14; text(s.toUpperCase(), M, { bold: true, size: 10, color: green }); y += 5; doc.setDrawColor(210, 220, 214); doc.line(M, y, W - M, y); y += 14; };
  const table = (cols, rows, widths) => {
    const xs = []; let x = M; widths.forEach((w) => { xs.push(x); x += w * (W - 2 * M); });
    ensure(18); doc.setFillColor(243, 246, 244); doc.rect(M, y - 11, W - 2 * M, 16, 'F');
    cols.forEach((c, i) => text(c, i ? xs[i] + widths[i] * (W - 2 * M) - 4 : xs[i] + 4, { bold: true, size: 8, color: [70, 70, 70], align: i ? 'right' : undefined }));
    y += 16;
    rows.forEach((r) => {
      ensure(16);
      r.forEach((c, i) => { const s = doc.splitTextToSize(safe(c), widths[i] * (W - 2 * M) - 8)[0]; text(s, i ? xs[i] + widths[i] * (W - 2 * M) - 4 : xs[i] + 4, { size: 9, align: i ? 'right' : undefined }); });
      doc.setDrawColor(232, 236, 233); doc.line(M, y + 5, W - M, y + 5); y += 16;
    });
  };
  const L = (s) => (s == null ? '–' : letter(s));
  const titleType = { day: 'Daily', week: 'Weekly', month: 'Monthly', quarter: 'Quarterly', half: 'Half-Year', year: 'Yearly' }[rep.type];
  // Header
  text('Million Dollar Body', M, { bold: true, size: 20, color: green }); y += 20;
  text(`${titleType} Report Card`, M, { bold: true, size: 14 }); y += 16;
  text(`${rep.range.label}${state.profile.name ? ' · ' + state.profile.name : ''}`, M, { size: 10, color: [90, 90, 90] }); y += 13;
  text(`Generated ${fullDate(todayKey())} · ${rep.tracked.length} of ${rep.days} days tracked`, M, { size: 9, color: [110, 110, 110] });
  const gl = letter(rep.overall);
  const gc = gradeColor(gl).match(/\w\w/g).map((h) => parseInt(h, 16));
  doc.setFillColor(...gc); doc.roundedRect(W - M - 66, M - 12, 66, 66, 10, 10, 'F');
  doc.setFont('helvetica', 'bold'); doc.setFontSize(36); doc.setTextColor(255, 255, 255); doc.text(gl === 'NA' ? '-' : gl, W - M - 33, M + 34, { align: 'center' });
  y += 14; doc.setDrawColor(...green); doc.setLineWidth(2); doc.line(M, y, W - M, y); doc.setLineWidth(0.5); y += 8;
  heading('Summary');
  table(['Measure', 'Value'], [
    ['Average calories / budget', `${fmt(rep.avgCal)} / ${fmt(rep.avgBudget)}`],
    ['Average water / goal', `${fmt(rep.avgWater)} / ${fmt(rep.waterTarget)} oz`],
    ['Weight', rep.weighIns.length > 1 ? `${rep.startW} → ${rep.endW} lb` : `${round(currentWeight(rep.to), 0.1)} lb`],
    ['Active minutes · steps · burned', `${fmt(rep.activeMin)} min · ${fmt(rep.steps)} · ${fmt(rep.burned)} cal`],
    ['Avg protein / carbs / fat', `${fmt(rep.avgP)} / ${fmt(rep.avgC)} / ${fmt(rep.avgF)} g`],
  ], [0.55, 0.45]);
  heading('Subjects');
  table(['Subject', 'Score', 'Grade'], [['cal', 'Calories'], ['water', 'Hydration'], ['nut', 'Nutrition'], ['act', 'Activity'], ['cons', 'Consistency']].map(([id, n]) => [n, rep.tracked.length ? round(rep.subj[id]) : '–', rep.tracked.length ? L(rep.subj[id]) : '–']), [0.6, 0.2, 0.2]);
  if (rep.type === 'day' && rep.rows[0]) {
    heading('Food log');
    table(['Food', 'Cal', 'P', 'C', 'F'], rep.rows[0].d.foods.map((f) => [`${MEALS.find((m) => m.id === f.meal).name}: ${f.name}`, fmt(f.cal), fmt(f.p), fmt(f.c), fmt(f.f)]), [0.52, 0.12, 0.12, 0.12, 0.12]);
  } else if (rep.months) {
    heading('Monthly breakdown');
    table(['Month', 'Tracked', 'Avg cal', 'Water', 'Active', 'Grade'], rep.months.map((m) => [m.label, `${m.tracked}/${m.days}`, m.cal ? fmt(m.cal) : '–', `${fmt(m.water)} oz`, `${fmt(m.min)} min`, L(m.score)]), [0.24, 0.14, 0.15, 0.17, 0.17, 0.13]);
  } else {
    heading('Daily breakdown');
    table(['Day', 'Cal / budget', 'Water', 'Active', 'Grade'], rep.rows.map((r) => [`${DOW[parseKey(r.k).getDay()]} ${shortDate(r.k)}${r.cheat ? ' (cheat)' : ''}`, `${r.t.cal ? fmt(r.t.cal) : '–'} / ${fmt(r.t.budget)}`, `${fmt(r.t.water)} oz`, `${fmt(r.t.activeMin)} min`, r.s ? L(r.s.overall) : '–']), [0.3, 0.22, 0.16, 0.16, 0.16]);
  }
  heading('Coach\u2019s comments');
  rep.comments.forEach((c) => { doc.splitTextToSize('• ' + safe(c), W - 2 * M).forEach((line) => { ensure(14); text(line, M, { size: 10 }); y += 14; }); });
  ensure(30); y += 16;
  text('Estimates only — not medical advice.', W / 2, { size: 8, color: [120, 120, 120], align: 'center' });
  const fileName = `MDB-${rep.type}-report-${rep.range.start}.pdf`;
  const blob = doc.output('blob');
  const file = new File([blob], fileName, { type: 'application/pdf' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: `${titleType} Report Card` }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(blob);
  const win = window.open(url, '_blank');
  if (!win) { const a = document.createElement('a'); a.href = url; a.download = fileName; a.click(); }
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/* ======================================================================
   Settings, Save Progress, backup
   ====================================================================== */
function openSettings() {
  const p = state.profile;
  const k = todayKey();
  const fmtBtn = (v, l) => `<button class="${state.settings.reportFormat === v ? 'on' : ''}" data-action="set-format" data-v="${v}">${l}</button>`;
  openSheet(`
    <div class="sheet-head"><h2>⚙️ Settings</h2><button class="sheet-close" data-action="close-sheet" aria-label="Close">✕</button></div>
    <div class="card">
      <h2>Your plan <button class="link-btn" data-action="edit-profile">Edit</button></h2>
      <div class="stats">
        <div class="stat"><small>Daily calories</small><b>${fmt(baseTarget(k))}</b></div>
        <div class="stat"><small>Water goal</small><b>${waterTarget(k)} oz</b></div>
        <div class="stat"><small>Goal</small><b>${p.goalWeight} lb</b><em> · ${p.pace} lb/wk</em></div>
        <div class="stat"><small>Burns per day</small><b>${fmt(tdee(p, currentWeight()))}</b></div>
      </div>
      <p class="tiny muted" style="margin-bottom:0">${p.sex === 'male' ? 'Male' : p.sex === 'female' ? 'Female' : 'Other'} · ${p.age} yrs · ${Math.floor(p.heightIn / 12)}′${p.heightIn % 12}″ · ${ACTIVITY_LEVELS[p.activity].label} · started ${fullDate(p.startDate)}</p>
    </div>
    <div class="card">
      <h2>Report card format</h2>
      <div class="segmented">${fmtBtn('print', '🖨️ Printable page')}${fmtBtn('pdf', '📄 PDF file')}</div>
      <p class="tiny muted" style="margin-bottom:0">Printable page opens the report in the app — use Print / Save if you want a copy. PDF builds a file and opens the Share sheet so you choose whether to keep it. Nothing is saved to your phone automatically.</p>
    </div>
    <div class="card">
      <h2>💾 Save progress</h2>
      <p class="small" style="margin-top:0">Everything is saved on this iPhone as you go. ${state.lastSaved ? `Last manual save: <b>${new Date(state.lastSaved).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</b>.` : ''}</p>
      <div class="btn-row"><button class="btn sm" data-action="save-progress">Save now</button><button class="btn sm" data-action="backup">Download backup</button></div>
      <label class="btn sm ghost block" style="margin-top:8px">Restore from backup<input type="file" id="restore-file" accept="application/json,.json" hidden></label>
      <p class="tiny muted" style="margin-bottom:0">Clearing Safari’s website data erases the app’s data. A backup file (a few KB) lets you restore it.</p>
    </div>
    <div class="card">
      <h2>💡 Tracking tips</h2>
      <ul class="nudges">${TRACKING_TIPS.map((t) => `<li><span>✔️</span><div>${esc(t)}</div></li>`).join('')}</ul>
    </div>
    <div class="card">
      <h2>Prototype tools</h2>
      <p class="tiny muted" style="margin-top:0">Fill the app with 4 weeks of sample data to preview report cards and rewards. This replaces your current logs.</p>
      <div class="btn-row"><button class="btn sm ghost" data-action="demo">Load sample data</button><button class="btn sm danger" data-action="reset">Erase all data</button></div>
    </div>
    <p class="tiny muted center">Million Dollar Body · prototype · estimates only, not medical advice</p>`);
  $('#restore-file').addEventListener('change', restoreBackup);
}

function saveProgress() {
  state.lastSaved = Date.now();
  persist();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  const when = new Date(state.lastSaved).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const days = Object.values(state.days).filter(hasDayData).length;
  openSheet(`
    <div class="celebrate"><span class="burst">✅</span><h2>Progress saved</h2>
      <p class="muted">Saved on this iPhone at ${when}.<br>${days} day${days === 1 ? '' : 's'} of tracking · ${Object.keys(state.foodHistory).length} remembered foods · ${state.rewards.wallet.length} coupons</p></div>
    <div class="card small"><b>Extra safety:</b> download a small backup file to Files or iCloud Drive. If you ever clear Safari data or switch phones, restore it from ⚙️ Settings.</div>
    <div class="btn-row"><button class="btn ghost" data-action="close-sheet">Done</button><button class="btn primary" data-action="backup">Download backup</button></div>`);
}

async function backup() {
  const name = `million-dollar-body-backup-${todayKey()}.json`;
  const blob = new Blob([JSON.stringify(state)], { type: 'application/json' });
  const file = new File([blob], name, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'Million Dollar Body backup' }); toast('Backup ready'); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  toast('Backup downloaded');
}

function restoreBackup(e) {
  const f = e.target.files[0];
  if (!f) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(reader.result);
      if (!data || !data.profile || !data.days) throw new Error('bad file');
      if (!confirm('Replace the data on this phone with the backup?')) return;
      state = Object.assign(defaultState(), data);
      invalidate();
      persist();
      closeSheet();
      render();
      toast('Backup restored ✅');
    } catch (err) { toast('That file isn’t a Million Dollar Body backup'); }
  };
  reader.readAsText(f);
}

function loadDemo() {
  if (!confirm('Replace your logs with 4 weeks of sample data?')) return;
  const p = state.profile;
  const t = todayKey();
  const start = addDays(t, -27);
  state.days = {};
  state.foodHistory = {};
  state.rewards = { wallet: [], badges: {}, daily: {}, weekly: {} };
  state.settings.seenReports = {};
  p.startDate = start;
  const plan = { breakfast: ['Oatmeal with milk', 'Scrambled eggs (2)', 'Greek yogurt, plain nonfat', 'Avocado toast', 'Protein shake with milk', 'Bagel with cream cheese'],
    lunch: ['Turkey sandwich', 'Chicken Caesar salad', 'Burrito bowl', 'Tuna, canned in water', 'Wrap, chicken', 'Chicken noodle soup'],
    dinner: ['Grilled chicken breast', 'Salmon fillet', 'Spaghetti with meat sauce', 'Chicken stir-fry with rice', 'Tacos, chicken', 'Steak, sirloin'],
    sides: ['Broccoli', 'Brown rice', 'Baked potato', 'Side salad', 'Sweet potato', 'Green beans'],
    snack: ['Apple', 'Almonds', 'String cheese', 'Protein bar', 'Popcorn, air-popped', 'Chocolate chip cookie', 'Potato chips', 'Banana'] };
  const find = (n) => FOODS.find((f) => f.name === n);
  let w = p.startWeight;
  for (let i = 0; i < 28; i++) {
    const k = addDays(start, i);
    const rnd = seeded('demo' + k);
    const d = day(k);
    if (k === t) { d.water = 24; continue; }
    if (rnd() < 0.08) continue; // a few untracked days
    const add = (meal, n, servings = 1) => { const f = find(n); const e = { id: uid(), meal, name: f.name, serving: f.serving, servings, cal: round(f.cal * servings), p: round(f.p * servings), c: round(f.c * servings), f: round(f.f * servings), cat: f.cat }; d.foods.push(e); rememberFood(e, k); };
    const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
    add('breakfast', pick(plan.breakfast));
    if (rnd() > 0.1) add('lunch', pick(plan.lunch));
    add('dinner', pick(plan.dinner), rnd() > 0.7 ? 1.5 : 1);
    add('dinner', pick(plan.sides));
    add('snack', pick(plan.snack));
    if (isCheatDay(k)) { add('dinner', 'Pizza, pepperoni', 3); add('snack', 'Ice cream'); add('snack', 'Beer', 2); }
    else {
      const goal = baseTarget(k) * (0.86 + rnd() * 0.3);
      let guard = 0;
      while (d.foods.reduce((s2, f) => s2 + f.cal, 0) < goal - 150 && guard++ < 6) add(rnd() > 0.5 ? 'snack' : 'lunch', pick(rnd() > 0.5 ? plan.snack : plan.lunch));
    }
    d.water = round(72 + rnd() * 48, 8);
    if (rnd() > 0.35) d.ex = dailyExercises(k).map((e) => e.id);
    else if (rnd() > 0.5) d.ex = [dailyExercises(k)[0].id];
    if (rnd() > 0.4) { const type = pick(['walk', 'brisk', 'strength', 'cycle', 'yoga']); const minutes = 20 + Math.floor(rnd() * 5) * 10; const def = ACTIVITIES.find((a) => a.id === type); d.acts.push({ id: uid(), type, minutes, steps: def.stepsPerMin ? round(minutes * def.stepsPerMin, 10) : 0, stepsEst: !!def.stepsPerMin, cal: round(actCalories(type, minutes, w)) }); }
    w -= 0.12 + (rnd() - 0.5) * 0.3;
    if (i % 4 === 0) { d.weight = round(w, 0.2); invalidate(); }
    // Rewards as if earned on the day
    if (d.ex.length >= 3) { const c = addCoupon('daily', k); state.rewards.daily[k] = c.id; if (rnd() > 0.5) c.redeemed = k; }
    const wk = weekStart(k);
    if (exerciseDaysThisWeek(k) >= 5 && !state.rewards.weekly[wk]) { const c = addCoupon('weekly', wk); state.rewards.weekly[wk] = c.id; }
  }
  invalidate();
  checkBadges(t);
  persist();
  closeSheet();
  ui.foodDay = t; ui.moveDay = t; ui.periodAnchor = t;
  render();
  toast('Sample data loaded — check Reports 📊');
}

/* ======================================================================
   Sheets, toast, small dialogs
   ====================================================================== */
function openSheet(html) {
  const sheet = $('#sheet');
  sheet.innerHTML = html;
  sheet.hidden = false;
  $('#sheet-backdrop').hidden = false;
  sheet.scrollTop = 0;
}
function closeSheet() {
  $('#sheet').hidden = true;
  $('#sheet-backdrop').hidden = true;
  $('#sheet').innerHTML = '';
}

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2400);
}

function openWeighIn() {
  openSheet(`
    <div class="sheet-head"><h2>⚖️ Weigh-in</h2><button class="sheet-close" data-action="close-sheet" aria-label="Close">✕</button></div>
    <p class="small muted" style="margin-top:0">Best: same time each morning, after the bathroom, before eating or drinking.</p>
    <label class="field"><span>Today’s weight</span><div class="suffix-wrap"><input class="input" id="wi" inputmode="decimal" value="${round(currentWeight(), 0.1)}"><em>lb</em></div></label>
    <button class="btn primary block" data-action="weigh-save">Save weigh-in</button>`);
  setTimeout(() => $('#wi').select(), 250);
}

function openWaterCustom(k) {
  openSheet(`
    <div class="sheet-head"><h2>💧 Add water</h2><button class="sheet-close" data-action="close-sheet" aria-label="Close">✕</button></div>
    <div class="chip-row" style="flex-wrap:wrap;margin-bottom:12px">${[4, 12, 20, 24, 32].map((oz) => `<button class="chip" data-action="water" data-oz="${oz}" data-day="${k}" data-close="1">${oz} oz</button>`).join('')}</div>
    <label class="field"><span>Custom amount</span><div class="suffix-wrap"><input class="input" id="wc" inputmode="numeric" placeholder="e.g. 10"><em>oz</em></div></label>
    <button class="btn primary block" data-action="water-custom-save" data-day="${k}">Add</button>`);
}

/* ======================================================================
   Event handling
   ====================================================================== */
document.addEventListener('click', (e) => {
  const tabBtn = e.target.closest('[data-tab]');
  if (tabBtn && tabBtn.closest('#tabbar')) { setTab(tabBtn.dataset.tab); return; }
  const el = e.target.closest('[data-action]');
  if (!el) {
    if (e.target.id === 'sheet-backdrop') closeSheet();
    return;
  }
  const a = el.dataset.action;
  const ds = el.dataset;
  switch (a) {
    // setup
    case 'setup-next': {
      const err = validateSetupStep();
      if (err) { const n = $('#setup-error'); if (n) n.textContent = err; return; }
      ui.setupStep++; render(); window.scrollTo(0, 0); break;
    }
    case 'setup-back': ui.setupStep = Math.max(0, ui.setupStep - 1); render(); window.scrollTo(0, 0); break;
    case 'setup-cancel': ui.draft = null; render(); break;
    case 'setup-set': ui.draft[ds.field] = ds.field === 'pace' ? parseFloat(ds.value) : ds.value; { const y = window.scrollY; render(); window.scrollTo(0, y); } break;
    case 'setup-finish': finishSetup(); break;
    // navigation
    case 'tab': closeSheet(); setTab(ds.tab); break;
    case 'food-day': ui.foodDay = addDays(ui.foodDay, +ds.dir); if (ui.foodDay > todayKey()) ui.foodDay = todayKey(); render(); break;
    case 'move-day': ui.moveDay = addDays(ui.moveDay, +ds.dir); if (ui.moveDay > todayKey()) ui.moveDay = todayKey(); render(); break;
    // food
    case 'add-food': openFoodSheet(ds.day, ds.meal); break;
    case 'quick-add': quickAdd(ds.day, ds.meal, ds.name); break;
    case 'del-food': { const d = day(ds.day); const i = d.foods.findIndex((f) => f.id === ds.id); if (i >= 0) { const [removed] = d.foods.splice(i, 1); afterChange({ k: ds.day, celebrate: false }); toast(`Removed ${removed.name}`); } break; }
    case 'copy-meal': {
      const src = day(addDays(ds.day, -1), false).foods.filter((f) => f.meal === ds.meal && !f.reward);
      src.forEach((f) => { const e2 = { ...f, id: uid(), at: Date.now() }; day(ds.day).foods.push(e2); rememberFood(e2, ds.day); });
      afterChange({ k: ds.day }); toast(`Copied ${src.length} item${src.length === 1 ? '' : 's'} from yesterday`); break;
    }
    case 'fd-meal': foodDraft.meal = ds.meal; $$('[data-action="fd-meal"]').forEach((b) => b.classList.toggle('on', b.dataset.meal === ds.meal)); $('#fd-save').textContent = `Add to ${MEALS.find((m) => m.id === ds.meal).name}`; renderFoodRecent(); break;
    case 'fd-pick': pickFood(acItems[+ds.i]); break;
    case 'fd-pick-recent': { const h = state.foodHistory[ds.name.toLowerCase()]; if (h) pickFood({ ...h, hist: true }); break; }
    case 'fd-step': { const v = clamp(round((foodDraft.servings || 0) + parseFloat(ds.d), 0.25), 0.25, 20); foodDraft.servings = v; $('#fd-servings').value = v; updateFoodPreview(); break; }
    case 'fd-manual': {
      foodDraft.manual = !foodDraft.manual;
      $('#fd-manual').hidden = !foodDraft.manual;
      el.textContent = foodDraft.manual ? 'Estimate macros for me' : 'I know the exact macros';
      if (foodDraft.manual) { const per = computeDraftPer(); ['p', 'c', 'f'].forEach((m) => { if (!$('#fd-' + m).value) $('#fd-' + m).value = per[m]; }); }
      updateFoodPreview(); break;
    }
    case 'fd-save': saveFoodDraft(); break;
    // water
    case 'water': {
      const d = day(ds.day);
      d.water = Math.max(0, d.water + parseInt(ds.oz, 10));
      if (ds.close) closeSheet();
      const hit = d.water >= waterTarget(ds.day) && d.water - parseInt(ds.oz, 10) < waterTarget(ds.day);
      afterChange({ k: ds.day });
      if (hit) toast('💧 Water goal reached! Nice work.');
      break;
    }
    case 'water-custom': openWaterCustom(ds.day); break;
    case 'water-custom-save': { const oz = parseInt($('#wc').value, 10); if (!oz) return toast('Enter ounces'); day(ds.day).water += oz; closeSheet(); afterChange({ k: ds.day }); break; }
    // exercise & activity
    case 'toggle-ex': {
      const d = day(todayKey());
      const i = d.ex.indexOf(ds.id);
      if (i >= 0) d.ex.splice(i, 1); else d.ex.push(ds.id);
      afterChange(); break;
    }
    case 'add-activity': openActivitySheet(ds.day); break;
    case 'act-type': actDraft.type = ds.id; actDraft.draw(); break;
    case 'act-step': actDraft.minutes = clamp((actDraft.minutes || 0) + parseInt(ds.d, 10), 5, 600); $('#act-min').value = actDraft.minutes; actDraft.draw(); break;
    case 'act-save': saveActivity(); break;
    case 'del-act': { const d = day(ds.day); d.acts = d.acts.filter((x) => x.id !== ds.id); afterChange({ k: ds.day, celebrate: false }); break; }
    // weight
    case 'weigh-in': openWeighIn(); break;
    case 'weigh-save': { const v = parseFloat($('#wi').value); if (!(v >= 70 && v <= 700)) return toast('Enter your weight in pounds'); day(todayKey()).weight = round(v, 0.1); closeSheet(); afterChange(); toast('Weigh-in saved ⚖️'); break; }
    // rewards
    case 'redeem': redeem(ds.id); break;
    case 'redeem-confirm': redeemConfirm(ds.id); break;
    case 'open-cheat': openCheatPicker(); break;
    case 'set-cheat': state.cheatDays[monthKey(ds.day)] = ds.day; persist(); closeSheet(); render(); toast(`🎉 Cheat day moved to ${longDate(ds.day)}`); break;
    case 'reset-cheat': delete state.cheatDays[ds.month]; persist(); closeSheet(); render(); toast('Cheat day reset to the suggested date'); break;
    // reports
    case 'period': ui.period = ds.p; ui.periodAnchor = todayKey(); render(); break;
    case 'period-shift': ui.periodAnchor = shiftPeriod(ui.period, ui.periodAnchor, +ds.dir); render(); break;
    case 'open-report': openReport(ui.period, ui.periodAnchor); break;
    case 'open-pending-report': state.settings.seenReports[ds.id] = todayKey(); persist(); ui.period = ds.type; ui.periodAnchor = ds.anchor; setTab('reports'); openReport(ds.type, ds.anchor); break;
    case 'close-report': closeReport(); break;
    case 'print-report': printReport(); break;
    // settings
    case 'open-settings': openSettings(); break;
    case 'edit-profile': startSetup(true); break;
    case 'set-format': state.settings.reportFormat = ds.v; persist(); $$('[data-action="set-format"]').forEach((b) => b.classList.toggle('on', b.dataset.v === ds.v)); if (ui.tab === 'reports') render(); break;
    case 'save-progress': saveProgress(); break;
    case 'backup': backup(); break;
    case 'demo': loadDemo(); break;
    case 'reset':
      if (confirm('Erase ALL data on this phone? This cannot be undone.')) { localStorage.removeItem(STORE_KEY); state = defaultState(); invalidate(); closeSheet(); ui.draft = null; ui.setupStep = 0; render(); }
      break;
    case 'close-sheet': closeSheet(); break;
    default: break;
  }
});

function computeDraftPer() {
  const n = foodDraft.servings || 1;
  const r = computeDraft();
  return { p: round(r.p / n), c: round(r.c / n), f: round(r.f / n) };
}

// Setup text inputs (kept in the draft without re-rendering, so the keyboard stays open)
document.addEventListener('input', (e) => {
  const f = e.target.dataset && e.target.dataset.setup;
  if (f && ui.draft) { ui.draft[f] = e.target.value; const n = $('#setup-error'); if (n) n.textContent = ''; }
});

// Re-render when the app comes back to the foreground (e.g. a new day started).
let lastDay = todayKey();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && todayKey() !== lastDay) {
    lastDay = todayKey(); ui.foodDay = lastDay; ui.moveDay = lastDay; ui.periodAnchor = lastDay; render();
  }
});

render();
