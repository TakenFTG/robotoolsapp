import { describe, expect, it } from 'vitest';
import { currentMatchIndex, hasStarted, LATE_GRACE_MS } from './current-match';

const at = (minutes: number) => new Date(Date.UTC(2026, 10, 21, 9, minutes)).toISOString();
const now = Date.parse(at(30));

type State = 'scored' | 'started' | 'upcoming';
const match = (state: State, minute: number) => ({
	scored: state === 'scored',
	startedAt: state === 'upcoming' ? null : at(minute),
	scheduledAt: at(minute)
});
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
		const rows = [{ scored: true, startedAt: null, scheduledAt: at(0) }, match('upcoming', 5)];
		expect(currentMatchIndex(rows, now)).toBe(1);
	});

	it('falls back to the clock, with grace for a late field, when nothing has started', () => {
		const rows = [0, 10, 16, 20, 40].map((minute) => match('upcoming', minute));
		// 09:16 is 14 minutes ago, inside the grace window; 09:10 is 20 minutes ago.
		expect(LATE_GRACE_MS).toBe(15 * 60_000);
		expect(currentMatchIndex(rows, now)).toBe(2);
	});

	it('treats an unscheduled match as still to come', () => {
		const rows = [match('upcoming', 0), { scored: false, startedAt: null, scheduledAt: null }];
		expect(currentMatchIndex(rows, now)).toBe(1);
	});

	it('returns -1 when every match is over', () => {
		expect(currentMatchIndex([match('scored', 0)], now)).toBe(-1);
		expect(currentMatchIndex([match('upcoming', 0)], now)).toBe(-1);
		expect(currentMatchIndex([], now)).toBe(-1);
	});
});

describe('hasStarted', () => {
	it('counts a start time or a score', () => {
		expect(hasStarted(match('started', 0))).toBe(true);
		expect(hasStarted(match('scored', 0))).toBe(true);
		expect(hasStarted(match('upcoming', 0))).toBe(false);
	});
});
