# Million Dollar Body — prototype

A portrait-only iPhone web app that tracks calories, water and activity, grades you with report cards, and rewards you with healthy treats, streaks and badges, plus one cheat day a month built into the schedule.

## Features in this prototype

- **Setup**: gender, age, height, current weight, goal weight and normal activity level. The app suggests a pace (0.5–2 lb/week), a goal date, daily calories, a water goal, and calorie-cutting swaps. Paces that would put calories below a safe floor are disabled.
- **Food log**: breakfast / lunch / dinner / snacks. Type a few letters and it suggests foods you've **eaten before** first, then ~150 built-in foods. Pick one to repeat it. There are one-tap chips for recent foods and a "Same as yesterday" button per meal. Protein, carbs and fat come from the food list or your past entry, or are estimated from the food type.
- **Water**: glasses view, +8 / +16 oz, custom amounts. The goal is half your body weight in oz, plus 12 oz per 30 minutes of logged activity.
- **Move (built-in activity tracker)**: log walks, runs, workouts, sports etc. by minutes (steps optional, estimated for walking). Calories burned are estimated from MET values, and half is added back to your budget.
- **Daily challenge**: 3 simple no-equipment exercises each day. Finish all 3 → healthy **treat coupon**. Finish the challenge 5 days in a week → bigger **weekly reward**. Coupons are saved in a wallet for later; tapping "Enjoy" logs the treat honestly.
- **Streaks & 15 badges**.
- **Cheat day**: one per month. The app picks a Saturday near mid-month and you can move it. Your target that day is maintenance, and it never hurts your grade.
- **Report cards**: Day, Week, Month, Quarter, Half-year, Year. Subjects are Calories, Hydration, Nutrition, Activity and Consistency, with A–F grades, a breakdown table, highlights and coach's comments. A banner on Today tells you when last week's, month's, quarter's etc. report is ready.
  - ⚙️ Settings → **Printable page** (default; nothing is stored) or **PDF file** (opens the Share sheet, so you decide whether to keep it).
- **💾 Save Progress**: data is saved on the phone automatically. The button confirms a save and offers a small backup file, which you can restore from ⚙️ Settings.
- **Sample data** (⚙️ → Prototype tools) fills 4 weeks so you can preview reports.

All data stays on the device (browser storage). Numbers are estimates, not medical advice.

## Try it on an iPhone

The app is static files, so any static host works. The easiest option is GitHub Pages:

1. In the GitHub repo: **Settings → Pages → Build and deployment → Deploy from a branch**, pick the branch and `/ (root)`, then Save.
2. Open the Pages URL in **Safari** on the iPhone.
3. Tap **Share → Add to Home Screen**. It then opens full-screen like an app.

To run it locally: `python3 -m http.server 8000` in this folder, then open `http://<your-computer-ip>:8000` on the phone (same Wi-Fi).

Tip: add `?today=2026-12-31` to the URL to preview the app as if it were another date.

## Files

- `index.html` — app shell
- `css/app.css` — styles (portrait / iPhone safe areas / print styles for report cards)
- `js/data.js` — built-in foods, exercises, treats, badges, tips
- `js/app.js` — app logic
- `vendor/jspdf.umd.min.js` — PDF library, loaded only when PDF format is chosen
- `manifest.json`, `icons/` — Home Screen app metadata

## Ideas for later

- A native SwiftUI version that reads steps and workouts from Apple Health
- Barcode scanning and an online food database
- Cloud sync / accounts
- Reminders (log meals, drink water, weigh-in day)
