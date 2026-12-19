# CadenceLock (Lite) — Keystroke Rhythm Authenticator

A biometric-style keystroke dynamics authenticator built for **Script Wars 2026** using pure Vanilla HTML5, CSS3, and ES6 JavaScript (zero frameworks, zero external libraries).

## Preview

### Enrollment Mode (3-Rep Capture)
![CadenceLock Enrollment Mode](./assets/enroll-preview.png)

### Unlock Mode (Access Granted & Live Cadence)
![CadenceLock Unlock Mode](./assets/unlock-preview.png)

### Rhythm Drift & Attempt History
![CadenceLock Rhythm Drift](./assets/drift-preview.png)

---

## Completed Checkpoints (12/12)
- [x] **3-Rep Enrollment & Persistence:** Enrolls a custom passphrase across 3 matching repetitions, averages inter-key flight times, and persists the profile in `localStorage` (`cadencelock_profile_v1`).
- [x] **High-Resolution Timing:** Captures keystrokes with `performance.now()` and blocks/ignores `event.repeat`.
- [x] **Strict Input Hygiene:** Blocks clipboard `paste` and drag-and-drop on both enrollment and verification inputs.
- [x] **Backspace & Buffer Sync:** Maintains a strict 1-to-1 invariant (`timestamps.length === input.value.length`) across Backspace, Delete, selections, and clears.
- [x] **Live Tolerance Slider:** Adjusts the millisecond tolerance window (`50ms–400ms`), updating the unlock/deny decision and cadence bar colors in real time.
- [x] **Live Visual Cadence Monitor:** Renders expected vs. actual flight-time bars during and after each attempt.
- [x] **Accessible Feedback:** Uses semantic `<main>`, `<section>`, `<form>`, and `<output aria-live="polite">` with numeric similarity scores.
- [x] **Responsive & Keyboard-Accessible UI:** Neo-brutalist studio layout with `:focus-visible` outlines and full keyboard navigation.
- [x] **Optional — Normalized Rhythm Mode:** Toggle between Strict Millisecond Mode and speed-invariant Normalized Rhythm Mode.
- [x] **Optional — Attempt History Log:** Persists and displays the last 5 unlock attempts with mode, tolerance, and score.
- [x] **Zero Console Errors:** Defensive `localStorage` wrappers and zero external asset dependencies.

---

## README Questions

### Question 01
> **If I type 5 letters, hit Backspace twice, and then hold Shift for a capital letter, how does your `keydown` handler keep the timestamps synced with the actual text? Show me where you handle that in your code.**

In `script.js`, `handleKeydown(event, input, timestamps, onUpdate)` enforces the invariant `timestamps.length === input.value.length` at every step:

1. **Typing 5 letters:** Each printable key satisfies `event.key.length === 1` (and `!event.repeat`), so `performance.now()` is appended to `timestamps` → 5 timestamps for 5 characters.
2. **Hitting Backspace twice:** The `if (event.key === 'Backspace')` branch splices out the exact deleted index (`timestamps.splice(start - 1, 1)`), removing 2 timestamps → 3 timestamps for 3 characters.
3. **Holding Shift:**
   - The initial `Shift` press has `event.key === 'Shift'` (`event.key.length !== 1`), so it exits at `if (event.key.length !== 1) return;` without pushing an orphan timestamp.
   - Any held-down repeat events for `Shift` exit immediately at `if (event.repeat) return;`.
   - When the capital letter (e.g., `'A'`) is pressed while holding `Shift`, `event.key` is `'A'` (`length === 1`), pushing exactly 1 timestamp → 4 timestamps for 4 characters.
4. **Defensive Fallback:** `syncTimestampsWithInput()` listens to the `input` event to guarantee the buffer stays trimmed or cleared if the field is cleared via browser controls.

### Question 02
> **Open your scoring function. If the saved gap between two keys is 200ms and I type it in 300ms, what exact score does your code give me, and what changes when I drag the tolerance slider?**

Scoring is handled deterministically by `scoreInterval(expectedMs, actualMs, toleranceMs)` and `evaluateAttempt(...)` in `script.js`:

```js
function scoreInterval(expectedMs, actualMs, toleranceMs) {
  const safeTolerance = Math.max(1, toleranceMs);
  const diff = Math.abs(actualMs - expectedMs);
  const rawScore = Math.max(0, 1 - diff / safeTolerance);
  return rawScore * 100;
}
```

For `expectedMs = 200` and `actualMs = 300` (`diff = 100ms`), with the unlock cutoff `UNLOCK_THRESHOLD = 65%`:

- **At default tolerance (`200ms`):** `Math.max(0, 1 - 100 / 200) * 100` = **`50.0%`** → **DENIED** (`50.0% < 65%`), bar colored **Warning (Amber)**.
- **Dragging the slider to `300ms` (more relaxed):** `Math.max(0, 1 - 100 / 300) * 100` = **`66.7%`** → **UNLOCKED** (`66.7% >= 65%`), bar flips to **Match (Green)**.
- **Dragging the slider to `100ms` (stricter):** `Math.max(0, 1 - 100 / 100) * 100` = **`0.0%`** → **DENIED**, bar flips to **Drift (Red)**.

**What changes when you drag the tolerance slider:**
Dragging `#tolerance-slider` updates `state.toleranceMs` (the denominator in `scoreInterval`) and immediately calls `reevaluateLiveSettings()`. Without requiring you to retype, it recalculates the last attempt's overall similarity percentage, flips the `<output id="verify-output">` verdict between **ACCESS GRANTED** and **ACCESS DENIED**, and recolors every bar in the Live Cadence Monitor (`match` ≥ 65%, `warn` ≥ 40%, `mismatch` < 40%).