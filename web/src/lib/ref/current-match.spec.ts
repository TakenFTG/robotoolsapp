import { describe, expect, it } from 'vitest';
import { currentMatchIndex, hasResult, hasStarted, LATE_GRACE_MS, latestMatchIndex } from './current-match';

const at = (minutes: number) => new Date(Date.UTC(2026, 10, 21, 9, minutes)).toISOString();
const now = Date.parse(at(30));

type State = 'scored' | 'started' | 'upcoming';
const match = (state: State, minute: number) => ({
	scored: state === 'scored',
	startedAt: state === 'upcoming' ? null : at(minute),
	scheduledAt: at(minute),
	red: { score: state === 'scored' ? 12 : 0 },
	blue: { score: state === 'scored' ? 8 : 0 }
});
const noScore = { red: { score: 0 }, blue: { score: 0 } };
const schedule = (...states: State[]) => states.map((state, index) => match(state, index * 5));

describe('currentMatchIndex', () => {
	it('picks the match after the last scored one when every started match is scored', () => {
		expect(currentMatchIndex(schedule('scored', 'scored', 'upcoming', 'upcoming'), now)).toBe(2);
	});

	it('follows start times when scores trail the field', () => {
		// Two scored, then four that have started with their scores still to come.
		const rows = schedule('scored', 'scored', 'started', 'started', 'started', 'started', 'upcoming', 'upcoming');
		expect(currentMatchIndex(rows, now)).toBe(5);
	});

	it('trusts results over the clock when the field runs behind', () => {
		expect(currentMatchIndex(schedule('scored', 'upcoming', 'upcoming', 'upcoming'), now)).toBe(1);
	});

	it('treats a scored match with no start time as played', () => {
		const rows = [{ scored: true, startedAt: null, scheduledAt: at(0), ...noScore }, match('upcoming', 5)];
		expect(currentMatchIndex(rows, now)).toBe(1);
	});

	it('counts a published score as played before the scored flag catches up', () => {
		// The shape that left an early match stranded above the current one: scores on
		// RobotEvents, `scored` still false, no start time.
		const stranded = { scored: false, startedAt: null, scheduledAt: at(0), red: { score: 30 }, blue: { score: 0 } };
		expect(currentMatchIndex([stranded, match('upcoming', 5)], now)).toBe(1);
		expect(currentMatchIndex([match('started', 0), stranded, match('upcoming', 10)], now)).toBe(2);
	});

	it('falls back to the clock, with grace for a late field, when nothing has started', () => {
		const rows = [0, 10, 16, 20, 40].map((minute) => match('upcoming', minute));
		// 09:16 is 14 minutes ago, inside the grace window; 09:10 is 20 minutes ago.
		expect(LATE_GRACE_MS).toBe(15 * 60_000);
		expect(currentMatchIndex(rows, now)).toBe(2);
	});

	it('treats an unscheduled match as still to come', () => {
		const rows = [match('upcoming', 0), { scored: false, startedAt: null, scheduledAt: null, ...noScore }];
		expect(currentMatchIndex(rows, now)).toBe(1);
	});

	it('returns -1 when every match is over', () => {
		expect(currentMatchIndex([match('scored', 0)], now)).toBe(-1);
		expect(currentMatchIndex([match('upcoming', 0)], now)).toBe(-1);
		expect(currentMatchIndex([], now)).toBe(-1);
	});
});

describe('hasResult', () => {
	it('counts the scored flag or a non-zero score, but not a start time alone', () => {
		expect(hasResult(match('scored', 0))).toBe(true);
		expect(hasResult({ ...match('upcoming', 0), blue: { score: 4 } })).toBe(true);
		expect(hasResult(match('started', 0))).toBe(false);
	});
});

describe('hasStarted', () => {
	it('counts a start time or a score', () => {
		expect(hasStarted(match('started', 0))).toBe(true);
		expect(hasStarted(match('scored', 0))).toBe(true);
		expect(hasStarted(match('upcoming', 0))).toBe(false);
	});
});

describe('latestMatchIndex', () => {
	it('picks the latest started match, scored or not', () => {
		expect(latestMatchIndex(schedule('scored', 'scored', 'started', 'upcoming'))).toBe(2);
		expect(latestMatchIndex(schedule('scored', 'scored', 'upcoming', 'upcoming'))).toBe(1);
	});

	it('picks the first match before the team has played', () => {
		expect(latestMatchIndex(schedule('upcoming', 'upcoming'))).toBe(0);
	});

	it('returns -1 with no matches', () => {
		expect(latestMatchIndex([])).toBe(-1);
	});
});
