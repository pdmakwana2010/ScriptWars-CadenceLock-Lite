(() => {
  'use strict';

  /* ==========================================================================
     CONSTANTS & STORAGE KEYS
     ========================================================================== */
  const STORAGE_PROFILE_KEY = 'cadencelock_profile_v1';
  const STORAGE_HISTORY_KEY = 'cadencelock_history_v1';
  const REQUIRED_REPS = 3;
  const MIN_PASSPHRASE_LENGTH = 4;
  const UNLOCK_THRESHOLD = 65; // Minimum % similarity required to unlock
  const MAX_HISTORY_ITEMS = 5;

  /* ==========================================================================
     APPLICATION STATE
     ========================================================================== */
  const state = {
    activeTab: 'enroll',
    profile: null, // { passphrase: string, expectedIntervals: number[], createdAt: number }
    history: [],   // Last 5 unlock attempts
    toleranceMs: 200,
    normalizedMode: false,

    // Enrollment working state
    enrollTargetPhrase: '',
    enrollSamples: [], // Array of interval arrays (length 0..3)

    // Keystroke timestamp buffers (Invariant: buffer.length === input.value.length)
    enrollTimestamps: [],
    verifyTimestamps: [],

    // Last verification attempt (kept so slider/toggle updates verdict & bars live)
    lastAttempt: null, // { text: string, intervals: number[] }
  };

  /* ==========================================================================
     DOM REFERENCES
     ========================================================================== */
  const dom = {
    profileStatusPill: document.getElementById('profile-status-pill'),
    profileStatusText: document.getElementById('profile-status-text'),
    resetProfileBtn: document.getElementById('reset-profile-btn'),

    tabEnroll: document.getElementById('tab-enroll'),
    tabVerify: document.getElementById('tab-verify'),
    enrollView: document.getElementById('enroll-view'),
    verifyView: document.getElementById('verify-view'),

    repSteps: Array.from(document.querySelectorAll('.rep-step')),
    enrollForm: document.getElementById('enroll-form'),
    enrollInput: document.getElementById('enroll-input'),
    enrollTargetBadge: document.getElementById('enroll-target-badge'),
    enrollSubmitBtn: document.getElementById('enroll-submit-btn'),
    enrollClearBtn: document.getElementById('enroll-clear-btn'),
    enrollRestartBtn: document.getElementById('enroll-restart-btn'),
    enrollFeedback: document.getElementById('enroll-feedback'),

    verifyNoProfile: document.getElementById('verify-no-profile'),
    jumpToEnrollBtn: document.getElementById('jump-to-enroll-btn'),
    verifyForm: document.getElementById('verify-form'),
    metaLength: document.getElementById('meta-length'),
    metaPace: document.getElementById('meta-pace'),
    metaThreshold: document.getElementById('meta-threshold'),
    toggleHintBtn: document.getElementById('toggle-hint-btn'),
    verifyInput: document.getElementById('verify-input'),
    verifyPhraseHint: document.getElementById('verify-phrase-hint'),
    verifyClearBtn: document.getElementById('verify-clear-btn'),
    verifyOutput: document.getElementById('verify-output'),
    verdictBadge: document.getElementById('verdict-badge'),
    verdictScore: document.getElementById('verdict-score'),
    verdictDetail: document.getElementById('verdict-detail'),

    toleranceSlider: document.getElementById('tolerance-slider'),
    toleranceValue: document.getElementById('tolerance-value'),
    normalizedToggle: document.getElementById('normalized-toggle'),
    scoringModeDesc: document.getElementById('scoring-mode-desc'),

    cadenceStage: document.getElementById('cadence-stage'),
    telKeys: document.getElementById('tel-keys'),
    telIntervals: document.getElementById('tel-intervals'),
    telLastFlight: document.getElementById('tel-last-flight'),

    historyList: document.getElementById('history-list'),
    clearHistoryBtn: document.getElementById('clear-history-btn'),
  };

  /* ==========================================================================
     CORE BIOMETRIC TIMING & SCORING ENGINE (PURE FUNCTIONS)
     ========================================================================== */

  /**
   * Computes inter-key flight times (ms) from raw performance.now() timestamps.
   * @param {number[]} timestamps
   * @returns {number[]}
   */
  function getIntervals(timestamps) {
    const deltas = [];
    for (let i = 1; i < timestamps.length; i++) {
      deltas.push(Math.max(0, timestamps[i] - timestamps[i - 1]));
    }
    return deltas;
  }

  /**
   * Averages an array of equal-length interval samples into a single rhythm profile.
   * @param {number[][]} samples
   * @returns {number[]}
   */
  function averageIntervals(samples) {
    if (!samples.length) return [];
    const len = samples[0].length;
    const averaged = new Array(len).fill(0);
    for (let i = 0; i < len; i++) {
      let sum = 0;
      for (let s = 0; s < samples.length; s++) {
        sum += samples[s][i];
      }
      averaged[i] = Number((sum / samples.length).toFixed(2));
    }
    return averaged;
  }

  /**
   * Scales actual intervals to match the total duration of the expected profile.
   * Preserves relative beat proportions regardless of overall typing speed.
   * @param {number[]} expected
   * @param {number[]} actual
   * @returns {number[]}
   */
  function normalizeIntervals(expected, actual) {
    const expectedSum = expected.reduce((acc, v) => acc + v, 0);
    const actualSum = actual.reduce((acc, v) => acc + v, 0);
    if (actualSum <= 0 || expectedSum <= 0) return actual.slice();
    const scale = expectedSum / actualSum;
    return actual.map((v) => v * scale);
  }

  /**
   * Deterministic per-interval similarity score (0 to 100).
   * Formula: Math.max(0, 1 - |actual - expected| / toleranceMs) * 100
   * @param {number} expectedMs
   * @param {number} actualMs
   * @param {number} toleranceMs
   * @returns {number}
   */
  function scoreInterval(expectedMs, actualMs, toleranceMs) {
    const safeTolerance = Math.max(1, toleranceMs);
    const diff = Math.abs(actualMs - expectedMs);
    const rawScore = Math.max(0, 1 - diff / safeTolerance);
    return rawScore * 100;
  }

  /**
   * Classifies a single interval score into visual feedback states.
   * @param {number} score
   * @returns {'match'|'warn'|'mismatch'}
   */
  function classifyIntervalScore(score) {
    if (score >= UNLOCK_THRESHOLD) return 'match';
    if (score >= 40) return 'warn';
    return 'mismatch';
  }

  /**
   * Evaluates a typing attempt against the stored rhythm profile.
   * @param {string} expectedText
   * @param {number[]} expectedIntervals
   * @param {string} actualText
   * @param {number[]} actualIntervals
   * @param {number} toleranceMs
   * @param {boolean} normalizedMode
   */
  function evaluateAttempt(
    expectedText,
    expectedIntervals,
    actualText,
    actualIntervals,
    toleranceMs,
    normalizedMode
  ) {
    const textMatches = actualText === expectedText;
    const comparedActual =
      normalizedMode && actualIntervals.length === expectedIntervals.length
        ? normalizeIntervals(expectedIntervals, actualIntervals)
        : actualIntervals;

    const pairCount = Math.min(expectedIntervals.length, comparedActual.length);
    const breakdown = [];
    let scoreSum = 0;

    for (let i = 0; i < pairCount; i++) {
      const exp = expectedIntervals[i];
      const act = comparedActual[i];
      const score = scoreInterval(exp, act, toleranceMs);
      scoreSum += score;
      breakdown.push({
        expected: exp,
        actual: act,
        delta: act - exp,
        score,
        state: classifyIntervalScore(score),
      });
    }

    const similarity =
      textMatches && expectedIntervals.length > 0
        ? Number((scoreSum / expectedIntervals.length).toFixed(1))
        : 0;

    const unlocked = textMatches && similarity >= UNLOCK_THRESHOLD;

    return {
      textMatches,
      similarity,
      unlocked,
      breakdown,
    };
  }

  /* ==========================================================================
     STRICT INPUT HYGIENE & TIMESTAMP SYNC
     ========================================================================== */

  /**
   * Keeps `timestamps` 1-to-1 synced with `input.value` on every keydown:
   * - Blocks & ignores `event.repeat` so held keys never add duplicate entries.
   * - Ignores modifier/navigation keys (Shift, Control, Alt, Meta, Enter, etc.)
   *   so holding Shift for a capital letter never pushes an orphan timestamp.
   * - On Backspace, splices out the exact deleted character timestamp(s).
   * - On printable single characters, records `performance.now()` at the caret.
   *
   * @param {KeyboardEvent} event
   * @param {HTMLInputElement} input
   * @param {number[]} timestamps
   * @param {() => void} onUpdate
   */
  function handleKeydown(event, input, timestamps, onUpdate) {
    // 1. Ignore held-down key repeats; prevent printable/Backspace repeats from desyncing text
    if (event.repeat) {
      if (event.key.length === 1 || event.key === 'Backspace' || event.key === 'Delete') {
        event.preventDefault();
      }
      return;
    }

    // 2. Allow browser shortcuts (Ctrl/Cmd/Alt combos) except paste (handled separately)
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }

    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? input.value.length;

    // 3. Handle Backspace cleanly without off-by-one drift
    if (event.key === 'Backspace') {
      if (end > start) {
        timestamps.splice(start, end - start);
      } else if (start > 0) {
        timestamps.splice(start - 1, 1);
      }
      // Schedule telemetry/bar refresh after browser updates input.value
      queueMicrotask(onUpdate);
      return;
    }

    // 4. Handle forward Delete cleanly
    if (event.key === 'Delete') {
      if (end > start) {
        timestamps.splice(start, end - start);
      } else if (start < timestamps.length) {
        timestamps.splice(start, 1);
      }
      queueMicrotask(onUpdate);
      return;
    }

    // 5. Ignore non-character keys (Shift, CapsLock, Tab, Enter, Escape, Arrows, etc.)
    if (event.key.length !== 1) {
      return;
    }

    // 6. Printable character (including Shift + letter, e.g. "A"): record high-res timestamp
    const now = performance.now();
    if (start === timestamps.length && end === timestamps.length) {
      timestamps.push(now);
    } else {
      timestamps.splice(start, end - start, now);
    }

    queueMicrotask(onUpdate);
  }

  /**
   * Defensive safety net on the `input` event (e.g., if user clears via browser X button
   * or cuts text via Ctrl+X) to guarantee `timestamps.length === input.value.length`.
   * @param {HTMLInputElement} input
   * @param {number[]} timestamps
   * @param {() => void} onUpdate
   */
  function syncTimestampsWithInput(input, timestamps, onUpdate) {
    const len = input.value.length;
    if (len === 0) {
      timestamps.length = 0;
    } else if (timestamps.length > len) {
      timestamps.length = len;
    } else if (timestamps.length < len) {
      // Fallback for IME/mobile composition where keydown key was "Unidentified"
      const now = performance.now();
      while (timestamps.length < len) {
        timestamps.push(now);
      }
    }
    onUpdate();
  }

  /**
   * Blocks clipboard paste & drag-drop into biometric inputs.
   * @param {Event} event
   * @param {HTMLInputElement} input
   * @param {(msg: string) => void} notify
   */
  function blockPasteOrDrop(event, input, notify) {
    event.preventDefault();
    input.classList.remove('is-shake');
    // Force reflow so rapid repeated paste attempts still trigger shake
    void input.offsetWidth;
    input.classList.add('is-shake');
    notify('PASTE BLOCKED — Keystroke cadence must be typed manually.');
  }

  /* ==========================================================================
     LOCALSTORAGE PERSISTENCE (SAFE WRAPPERS)
     ========================================================================== */

  function loadStorage() {
    try {
      const rawProfile = localStorage.getItem(STORAGE_PROFILE_KEY);
      if (rawProfile) {
        const parsed = JSON.parse(rawProfile);
        if (
          parsed &&
          typeof parsed.passphrase === 'string' &&
          Array.isArray(parsed.expectedIntervals) &&
          parsed.expectedIntervals.length === parsed.passphrase.length - 1
        ) {
          state.profile = parsed;
        }
      }
      const rawHistory = localStorage.getItem(STORAGE_HISTORY_KEY);
      if (rawHistory) {
        const parsedHist = JSON.parse(rawHistory);
        if (Array.isArray(parsedHist)) {
          state.history = parsedHist.slice(0, MAX_HISTORY_ITEMS);
        }
      }
    } catch {
      // Gracefully ignore storage access errors in restricted environments
    }
  }

  function saveProfile(profile) {
    state.profile = profile;
    try {
      if (profile) {
        localStorage.setItem(STORAGE_PROFILE_KEY, JSON.stringify(profile));
      } else {
        localStorage.removeItem(STORAGE_PROFILE_KEY);
      }
    } catch {
      // Ignore quota/privacy errors
    }
  }

  function saveHistory(history) {
    state.history = history.slice(0, MAX_HISTORY_ITEMS);
    try {
      localStorage.setItem(STORAGE_HISTORY_KEY, JSON.stringify(state.history));
    } catch {
      // Ignore quota/privacy errors
    }
  }

  /* ==========================================================================
     RENDERING: UI STATE, CADENCE BARS & HISTORY
     ========================================================================== */

  function formatChar(ch) {
    return ch === ' ' ? '␣' : ch;
  }

  function setEnrollFeedback(message, feedbackState = 'idle') {
    dom.enrollFeedback.textContent = message;
    dom.enrollFeedback.dataset.state = feedbackState;
  }

  function updateTelemetry(timestamps) {
    const intervals = getIntervals(timestamps);
    dom.telKeys.textContent = String(timestamps.length);
    dom.telIntervals.textContent = String(intervals.length);
    if (intervals.length > 0) {
      dom.telLastFlight.textContent = `${Math.round(intervals[intervals.length - 1])} ms`;
    } else {
      dom.telLastFlight.textContent = '-- ms';
    }
  }

  /**
   * Renders the Live Cadence Monitor for either Verification (expected vs actual)
   * or Enrollment (live raw beat bars).
   */
  function renderCadenceBars(options) {
    const { text, expectedIntervals = [], actualIntervals = [], breakdown = [] } = options;
    const totalPairs = Math.max(expectedIntervals.length, actualIntervals.length);

    if (totalPairs === 0) {
      dom.cadenceStage.innerHTML =
        '<p class="cadence-empty">Start typing to visualize inter-key flight intervals (ms).</p>';
      return;
    }

    // Scale bars relative to max interval (minimum floor 300ms so fast typing looks proportional)
    const maxVal = Math.max(
      300,
      ...expectedIntervals,
      ...actualIntervals
    );

    const frag = document.createDocumentFragment();

    for (let i = 0; i < totalPairs; i++) {
      const pairLabel =
        text && i + 1 < text.length
          ? `${formatChar(text[i])}→${formatChar(text[i + 1])}`
          : `#${i + 1}`;

      const exp = expectedIntervals[i];
      const act = actualIntervals[i];
      const item = breakdown[i];

      const row = document.createElement('div');
      row.className = 'cadence-row';

      const pairEl = document.createElement('span');
      pairEl.className = 'cadence-pair';
      pairEl.textContent = pairLabel;

      const barsEl = document.createElement('div');
      barsEl.className = 'cadence-bars';

      // Expected bar (shown whenever an enrolled profile is being compared)
      if (typeof exp === 'number') {
        const expTrack = document.createElement('div');
        expTrack.className = 'bar-track';
        const expFill = document.createElement('div');
        expFill.className = 'bar-fill is-expected';
        expFill.style.width = `${Math.min(100, (exp / maxVal) * 100)}%`;
        expTrack.appendChild(expFill);
        barsEl.appendChild(expTrack);
      }

      // Actual bar
      const actTrack = document.createElement('div');
      actTrack.className = 'bar-track';
      const actFill = document.createElement('div');
      actFill.className = 'bar-fill is-actual';
      actFill.dataset.state = item ? item.state : 'neutral';
      const actWidth = typeof act === 'number' ? Math.min(100, (act / maxVal) * 100) : 0;
      actFill.style.width = `${actWidth}%`;
      actTrack.appendChild(actFill);
      barsEl.appendChild(actTrack);

      // Numeric readout
      const readoutEl = document.createElement('div');
      readoutEl.className = 'cadence-readout';

      if (typeof exp === 'number' && typeof act === 'number') {
        const diff = Math.round(act - exp);
        const sign = diff >= 0 ? '+' : '';
        readoutEl.innerHTML = `${Math.round(act)}ms <span class="delta-tag">${sign}${diff}ms / ${Math.round(exp)}ms</span>`;
      } else if (typeof exp === 'number') {
        readoutEl.innerHTML = `-- <span class="delta-tag">exp ${Math.round(exp)}ms</span>`;
      } else if (typeof act === 'number') {
        readoutEl.innerHTML = `${Math.round(act)}ms <span class="delta-tag">live beat</span>`;
      }

      row.append(pairEl, barsEl, readoutEl);
      frag.appendChild(row);
    }

    dom.cadenceStage.innerHTML = '';
    dom.cadenceStage.appendChild(frag);
  }

  function renderProfileHeader() {
    if (state.profile) {
      dom.profileStatusPill.dataset.state = 'enrolled';
      dom.profileStatusText.textContent = `PROFILE ACTIVE (${state.profile.passphrase.length} CHARS)`;
      dom.resetProfileBtn.hidden = false;

      dom.verifyNoProfile.hidden = true;
      dom.verifyForm.hidden = false;

      const avgMs = Math.round(
        state.profile.expectedIntervals.reduce((a, b) => a + b, 0) /
          state.profile.expectedIntervals.length
      );
      dom.metaLength.textContent = `${state.profile.passphrase.length} chars`;
      dom.metaPace.textContent = `${avgMs} ms/key`;
      dom.metaThreshold.textContent = `${UNLOCK_THRESHOLD}%`;
      dom.verifyPhraseHint.textContent = `Enrolled phrase: "${state.profile.passphrase}"`;
    } else {
      dom.profileStatusPill.dataset.state = 'empty';
      dom.profileStatusText.textContent = 'NO PROFILE ENROLLED';
      dom.resetProfileBtn.hidden = true;

      dom.verifyNoProfile.hidden = false;
      dom.verifyForm.hidden = true;
    }
  }

  function renderEnrollSteps() {
    const completed = state.enrollSamples.length;
    dom.repSteps.forEach((stepEl, idx) => {
      stepEl.classList.toggle('is-done', idx < completed);
      stepEl.classList.toggle('is-current', idx === completed);
    });

    if (completed > 0) {
      dom.enrollTargetBadge.hidden = false;
      dom.enrollTargetBadge.textContent = `TARGET: "${state.enrollTargetPhrase}"`;
      dom.enrollRestartBtn.hidden = false;
    } else {
      dom.enrollTargetBadge.hidden = true;
      dom.enrollRestartBtn.hidden = true;
    }

    const nextRep = Math.min(REQUIRED_REPS, completed + 1);
    dom.enrollSubmitBtn.textContent = `CAPTURE REP ${nextRep}/${REQUIRED_REPS}`;
  }

  function renderHistory() {
    if (!state.history.length) {
      dom.historyList.innerHTML = '<li class="history-empty">No unlock attempts recorded yet.</li>';
      return;
    }

    const frag = document.createDocumentFragment();
    state.history.forEach((entry) => {
      const li = document.createElement('li');
      li.className = 'history-item';

      const left = document.createElement('div');
      left.className = 'history-left';

      const badge = document.createElement('span');
      badge.className = `history-badge ${entry.unlocked ? 'is-unlocked' : 'is-denied'}`;
      badge.textContent = entry.unlocked ? 'UNLOCKED' : 'DENIED';

      const meta = document.createElement('span');
      meta.className = 'history-meta';
      meta.textContent = `${entry.time} · ±${entry.toleranceMs}ms · ${entry.mode}`;

      left.append(badge, meta);

      const score = document.createElement('span');
      score.className = 'history-score';
      score.textContent = entry.textMatches ? `${entry.similarity.toFixed(1)}%` : 'WRONG TEXT';

      li.append(left, score);
      frag.appendChild(li);
    });

    dom.historyList.innerHTML = '';
    dom.historyList.appendChild(frag);
  }

  function renderVerdict(result) {
    if (!result) {
      dom.verifyOutput.dataset.state = 'idle';
      dom.verdictBadge.textContent = 'AWAITING INPUT';
      dom.verdictScore.textContent = '--%';
      dom.verdictDetail.textContent = 'Type your passphrase and press Enter to authenticate.';
      return;
    }

    if (!result.textMatches) {
      dom.verifyOutput.dataset.state = 'denied';
      dom.verdictBadge.textContent = 'ACCESS DENIED // TEXT MISMATCH';
      dom.verdictScore.textContent = '0.0%';
      dom.verdictDetail.textContent = 'Passphrase characters do not match the enrolled profile.';
      return;
    }

    if (result.unlocked) {
      dom.verifyOutput.dataset.state = 'unlocked';
      dom.verdictBadge.textContent = 'ACCESS GRANTED // CADENCE MATCH';
      dom.verdictScore.textContent = `${result.similarity.toFixed(1)}%`;
      dom.verdictDetail.textContent = `Passed ≥${UNLOCK_THRESHOLD}% threshold at ±${state.toleranceMs}ms (${
        state.normalizedMode ? 'Normalized' : 'Strict'
      } mode).`;
    } else {
      dom.verifyOutput.dataset.state = 'denied';
      dom.verdictBadge.textContent = 'ACCESS DENIED // RHYTHM DRIFT';
      dom.verdictScore.textContent = `${result.similarity.toFixed(1)}%`;
      dom.verdictDetail.textContent = `Text matched, but rhythm scored below ${UNLOCK_THRESHOLD}% at ±${state.toleranceMs}ms.`;
    }
  }

  /* ==========================================================================
     LIVE UPDATES & RE-EVALUATION
     ========================================================================== */

  function refreshEnrollLiveView() {
    updateTelemetry(state.enrollTimestamps);
    const intervals = getIntervals(state.enrollTimestamps);
    renderCadenceBars({
      text: dom.enrollInput.value,
      actualIntervals: intervals,
    });
  }

  function refreshVerifyLiveView() {
    updateTelemetry(state.verifyTimestamps);
    if (!state.profile) return;

    const liveText = dom.verifyInput.value;
    const liveIntervals = getIntervals(state.verifyTimestamps);

    // Live beat-by-beat comparison while typing
    const breakdown = liveIntervals.map((act, i) => {
      const exp = state.profile.expectedIntervals[i];
      if (typeof exp !== 'number') {
        return { expected: 0, actual: act, delta: 0, score: 0, state: 'mismatch' };
      }
      const score = scoreInterval(exp, act, state.toleranceMs);
      return {
        expected: exp,
        actual: act,
        delta: act - exp,
        score,
        state: classifyIntervalScore(score),
      };
    });

    renderCadenceBars({
      text: state.profile.passphrase,
      expectedIntervals: state.profile.expectedIntervals,
      actualIntervals: liveIntervals,
      breakdown,
    });

    // Clear stale verdict once user starts typing a fresh attempt
    if (liveText.length > 0 && state.lastAttempt) {
      state.lastAttempt = null;
      renderVerdict(null);
    }
  }

  /**
   * Re-scores the last submitted attempt whenever the tolerance slider
   * or Normalized Mode toggle is changed, updating both verdict & bars live.
   */
  function reevaluateLiveSettings() {
    if (state.activeTab !== 'verify' || !state.profile) return;

    if (state.lastAttempt) {
      const result = evaluateAttempt(
        state.profile.passphrase,
        state.profile.expectedIntervals,
        state.lastAttempt.text,
        state.lastAttempt.intervals,
        state.toleranceMs,
        state.normalizedMode
      );
      renderVerdict(result);
      renderCadenceBars({
        text: state.profile.passphrase,
        expectedIntervals: state.profile.expectedIntervals,
        actualIntervals: state.normalizedMode && state.lastAttempt.intervals.length === state.profile.expectedIntervals.length
          ? normalizeIntervals(state.profile.expectedIntervals, state.lastAttempt.intervals)
          : state.lastAttempt.intervals,
        breakdown: result.breakdown,
      });
    } else {
      refreshVerifyLiveView();
    }
  }

  /* ==========================================================================
     TAB NAVIGATION & FORM HANDLERS
     ========================================================================== */

  function switchTab(tab) {
    state.activeTab = tab;
    const isEnroll = tab === 'enroll';

    dom.tabEnroll.classList.toggle('is-active', isEnroll);
    dom.tabEnroll.setAttribute('aria-selected', String(isEnroll));
    dom.tabVerify.classList.toggle('is-active', !isEnroll);
    dom.tabVerify.setAttribute('aria-selected', String(!isEnroll));

    dom.enrollView.hidden = !isEnroll;
    dom.verifyView.hidden = isEnroll;

    if (isEnroll) {
      refreshEnrollLiveView();
      dom.enrollInput.focus();
    } else {
      state.lastAttempt = null;
      renderVerdict(null);
      if (state.profile) {
        refreshVerifyLiveView();
        dom.verifyInput.focus();
      } else {
        renderCadenceBars({ text: '' });
      }
    }
  }

  function clearEnrollInput() {
    dom.enrollInput.value = '';
    state.enrollTimestamps.length = 0;
    refreshEnrollLiveView();
    dom.enrollInput.focus();
  }

  function resetEnrollmentDraft() {
    state.enrollTargetPhrase = '';
    state.enrollSamples = [];
    renderEnrollSteps();
    clearEnrollInput();
    setEnrollFeedback('Enrollment draft reset. Record sample 1 of 3.', 'idle');
  }

  function handleEnrollSubmit(event) {
    event.preventDefault();
    const typed = dom.enrollInput.value;

    if (typed.length < MIN_PASSPHRASE_LENGTH) {
      setEnrollFeedback(
        `Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters long.`,
        'error'
      );
      dom.enrollInput.focus();
      return;
    }

    if (state.enrollTimestamps.length !== typed.length) {
      setEnrollFeedback('Timing buffer out of sync. Please retype cleanly.', 'error');
      clearEnrollInput();
      return;
    }

    // Rep 1 locks the target phrase; Reps 2 & 3 must match it exactly
    if (state.enrollSamples.length === 0) {
      state.enrollTargetPhrase = typed;
    } else if (typed !== state.enrollTargetPhrase) {
      setEnrollFeedback(
        `Mismatch! Must match Rep 1 exactly ("${state.enrollTargetPhrase}"). Try again.`,
        'error'
      );
      clearEnrollInput();
      return;
    }

    const intervals = getIntervals(state.enrollTimestamps);
    state.enrollSamples.push(intervals);
    renderEnrollSteps();

    if (state.enrollSamples.length < REQUIRED_REPS) {
      const remaining = REQUIRED_REPS - state.enrollSamples.length;
      setEnrollFeedback(
        `Sample ${state.enrollSamples.length}/${REQUIRED_REPS} captured! Type it ${remaining} more time${remaining > 1 ? 's' : ''}.`,
        'warn'
      );
      clearEnrollInput();
      return;
    }

    // All 3 reps captured -> compute average profile and persist
    const expectedIntervals = averageIntervals(state.enrollSamples);
    saveProfile({
      passphrase: state.enrollTargetPhrase,
      expectedIntervals,
      createdAt: Date.now(),
    });

    // Reset draft and switch to Unlock tab
    state.enrollTargetPhrase = '';
    state.enrollSamples = [];
    dom.enrollInput.value = '';
    state.enrollTimestamps.length = 0;

    renderEnrollSteps();
    renderProfileHeader();
    setEnrollFeedback('Profile enrolled & saved to localStorage! Switching to Unlock mode.', 'success');
    switchTab('verify');
  }

  function clearVerifyInput() {
    dom.verifyInput.value = '';
    state.verifyTimestamps.length = 0;
    state.lastAttempt = null;
    renderVerdict(null);
    refreshVerifyLiveView();
    dom.verifyInput.focus();
  }

  function handleVerifySubmit(event) {
    event.preventDefault();
    if (!state.profile) return;

    const typed = dom.verifyInput.value;
    if (!typed.length) {
      dom.verifyInput.focus();
      return;
    }

    const intervals = getIntervals(state.verifyTimestamps);
    const result = evaluateAttempt(
      state.profile.passphrase,
      state.profile.expectedIntervals,
      typed,
      intervals,
      state.toleranceMs,
      state.normalizedMode
    );

    // Save snapshot for live slider re-evaluation
    state.lastAttempt = { text: typed, intervals: intervals.slice() };
    renderVerdict(result);

    const displayActual =
      state.normalizedMode && intervals.length === state.profile.expectedIntervals.length
        ? normalizeIntervals(state.profile.expectedIntervals, intervals)
        : intervals;

    renderCadenceBars({
      text: state.profile.passphrase,
      expectedIntervals: state.profile.expectedIntervals,
      actualIntervals: displayActual,
      breakdown: result.breakdown,
    });

    // Record in Attempt History (last 5)
    const nowTime = new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    const entry = {
      unlocked: result.unlocked,
      textMatches: result.textMatches,
      similarity: result.similarity,
      toleranceMs: state.toleranceMs,
      mode: state.normalizedMode ? 'NORM' : 'STRICT',
      time: nowTime,
    };
    saveHistory([entry, ...state.history]);
    renderHistory();

    // Reset live input buffer cleanly for the next attempt
    dom.verifyInput.value = '';
    state.verifyTimestamps.length = 0;
    updateTelemetry(state.verifyTimestamps);
    dom.verifyInput.focus();
  }

  /* ==========================================================================
     EVENT WIRING & INITIALIZATION
     ========================================================================== */

  function bindEvents() {
    // Tabs
    dom.tabEnroll.addEventListener('click', () => switchTab('enroll'));
    dom.tabVerify.addEventListener('click', () => switchTab('verify'));
    dom.jumpToEnrollBtn.addEventListener('click', () => switchTab('enroll'));

    // Wipe Profile
    dom.resetProfileBtn.addEventListener('click', () => {
      saveProfile(null);
      state.lastAttempt = null;
      renderProfileHeader();
      renderVerdict(null);
      switchTab('enroll');
      setEnrollFeedback('Profile wiped. Record 3 samples to enroll a new cadence.', 'warn');
    });

    // Enrollment Input Hygiene & Form
    dom.enrollInput.addEventListener('keydown', (e) =>
      handleKeydown(e, dom.enrollInput, state.enrollTimestamps, refreshEnrollLiveView)
    );
    dom.enrollInput.addEventListener('input', () =>
      syncTimestampsWithInput(dom.enrollInput, state.enrollTimestamps, refreshEnrollLiveView)
    );
    dom.enrollInput.addEventListener('paste', (e) =>
      blockPasteOrDrop(e, dom.enrollInput, (msg) => setEnrollFeedback(msg, 'error'))
    );
    dom.enrollInput.addEventListener('drop', (e) =>
      blockPasteOrDrop(e, dom.enrollInput, (msg) => setEnrollFeedback(msg, 'error'))
    );
    dom.enrollForm.addEventListener('submit', handleEnrollSubmit);
    dom.enrollClearBtn.addEventListener('click', clearEnrollInput);
    dom.enrollRestartBtn.addEventListener('click', resetEnrollmentDraft);

    // Verification Input Hygiene & Form
    dom.verifyInput.addEventListener('keydown', (e) =>
      handleKeydown(e, dom.verifyInput, state.verifyTimestamps, refreshVerifyLiveView)
    );
    dom.verifyInput.addEventListener('input', () =>
      syncTimestampsWithInput(dom.verifyInput, state.verifyTimestamps, refreshVerifyLiveView)
    );
    dom.verifyInput.addEventListener('paste', (e) =>
      blockPasteOrDrop(e, dom.verifyInput, (msg) => {
        dom.verifyOutput.dataset.state = 'denied';
        dom.verdictBadge.textContent = 'PASTE BLOCKED';
        dom.verdictScore.textContent = '--%';
        dom.verdictDetail.textContent = msg;
      })
    );
    dom.verifyInput.addEventListener('drop', (e) =>
      blockPasteOrDrop(e, dom.verifyInput, (msg) => {
        dom.verifyOutput.dataset.state = 'denied';
        dom.verdictBadge.textContent = 'DROP BLOCKED';
        dom.verdictScore.textContent = '--%';
        dom.verdictDetail.textContent = msg;
      })
    );
    dom.verifyForm.addEventListener('submit', handleVerifySubmit);
    dom.verifyClearBtn.addEventListener('click', clearVerifyInput);

    // Toggle phrase hint
    dom.toggleHintBtn.addEventListener('click', () => {
      const showing = !dom.verifyPhraseHint.hidden;
      dom.verifyPhraseHint.hidden = showing;
      dom.toggleHintBtn.textContent = showing ? 'SHOW PHRASE' : 'HIDE PHRASE';
      dom.toggleHintBtn.setAttribute('aria-pressed', String(!showing));
    });

    // Tolerance Slider (updates live verdict & cadence bars)
    dom.toleranceSlider.addEventListener('input', () => {
      state.toleranceMs = Number(dom.toleranceSlider.value);
      dom.toleranceValue.textContent = `±${state.toleranceMs} ms`;
      reevaluateLiveSettings();
    });

    // Normalized Rhythm Mode Toggle
    dom.normalizedToggle.addEventListener('change', () => {
      state.normalizedMode = dom.normalizedToggle.checked;
      dom.scoringModeDesc.textContent = state.normalizedMode
        ? 'Normalized Rhythm Mode: compares relative beat proportions regardless of overall typing speed.'
        : 'Strict Millisecond Mode: compares raw flight times directly.';
      reevaluateLiveSettings();
    });

    // Clear Attempt History
    dom.clearHistoryBtn.addEventListener('click', () => {
      saveHistory([]);
      renderHistory();
    });
  }

  function init() {
    loadStorage();
    bindEvents();
    renderEnrollSteps();
    renderProfileHeader();
    renderHistory();

    // If a profile is already persisted, open directly in Unlock mode
    switchTab(state.profile ? 'verify' : 'enroll');
  }

  init();
})();