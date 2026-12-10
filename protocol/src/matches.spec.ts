import { describe, expect, it } from 'vitest';
import { compareMatches } from './matches';

const match = (round: number, matchnum: number, scheduledAt: string | null = null) => ({ round, matchnum, scheduledAt });

describe('compareMatches', () => {
	it('puts eliminations after quals in play order, even with no scheduled time', () => {
		const final = match(5, 1);
		const semi = match(4, 1);
		const quarter = match(3, 1);
		const r16 = match(6, 1);
		const qual = match(2, 40, '2026-11-21T15:00:00Z');
		const practice = match(1, 1, '2026-11-21T08:00:00Z');
		expect([final, r16, semi, qual, quarter, practice].sort(compareMatches)).toEqual([practice, qual, r16, quarter, semi, final]);
	});

	it('orders a stage by scheduled time, then unscheduled matches by number', () => {
		const early = match(2, 2, '2026-11-21T09:00:00Z');
		const late = match(2, 1, '2026-11-21T10:00:00Z');
		const unscheduled = match(2, 3);
		expect([unscheduled, late, early].sort(compareMatches)).toEqual([early, late, unscheduled]);
		expect([match(3, 2), match(3, 1)].sort(compareMatches).map((item) => item.matchnum)).toEqual([1, 2]);
	});
});
