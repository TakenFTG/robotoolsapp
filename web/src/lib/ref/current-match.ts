/**
 * Which match in the ref app's schedule is on the field now, so the list can open there
 * instead of at the first match of the day.
 */

/**
 * With no results synced at all, a match counts as current until this long after its
 * scheduled time. Fields run late, and a match that should have started ten minutes ago is
 * often the one on the field now.
 */
export const LATE_GRACE_MS = 15 * 60_000;

interface ScheduledMatch {
	scored: boolean;
	startedAt: string | null;
	scheduledAt: string | null;
	red: { score: number };
	blue: { score: number };
}

/**
 * Whether a match has a result.
 *
 * `scored` is Tournament Manager's flag and is right when set, but it lags, and a match can
 * reach RobotEvents with its scores and the flag still false. A non-zero score settles it,
 * as on the judges' Matches tab. A genuine 0–0 is indistinguishable from no result until
 * the flag arrives.
 */
export function hasResult(match: ScheduledMatch): boolean {
	return match.scored || match.red.score > 0 || match.blue.score > 0;
}

/**
 * Whether a match has been put on the field.
 *
 * `startedAt` is the direct signal: Tournament Manager publishes it when the match starts.
 * A result comes later, once the score is entered and committed, and at a busy event it
 * trails the field by several matches — trusting it alone put the ref app's current match
 * about six behind. Same reasoning as the judges' Matches tab.
 */
export function hasStarted(match: ScheduledMatch): boolean {
	return hasResult(match) || match.startedAt !== null;
}

/**
 * The index in `rows` (sorted by schedule) of the match on the field now, or -1 once every
 * match is over.
 *
 * The last match to have started is the current one while its result is still to come: it is
 * either running or has just finished. Once it is scored, the next one is. When nothing in
 * `rows` has started — results aren't syncing, or the day has only just begun — the clock
 * stands in.
 *
 * `rows` must include played matches, since they are what places the current one.
 */
export function currentMatchIndex(rows: readonly ScheduledMatch[], now: number): number {
	let lastStarted = -1;
	rows.forEach((row, index) => {
		if (hasStarted(row)) lastStarted = index;
	});

	if (lastStarted >= 0) {
		if (!hasResult(rows[lastStarted])) return lastStarted;
		return lastStarted + 1 < rows.length ? lastStarted + 1 : -1;
	}
	return rows.findIndex((row) => !row.scheduledAt || Date.parse(row.scheduledAt) + LATE_GRACE_MS >= now);
}

/**
 * The index in `rows` (one team's matches, sorted by schedule) of the match an incident is
 * most likely about, or -1 when `rows` is empty.
 *
 * That is the team's latest match to have started: a ref logs an incident during or just
 * after the match it happened in. Waiting for its score instead would pick an older match,
 * since results trail the field. Before the team has played, it is their first match.
 */
export function latestMatchIndex(rows: readonly ScheduledMatch[]): number {
	let lastStarted = -1;
	rows.forEach((row, index) => {
		if (hasStarted(row)) lastStarted = index;
	});
	return lastStarted >= 0 ? lastStarted : rows.length > 0 ? 0 : -1;
}
