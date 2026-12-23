import { describe, expect, it } from 'vitest';
import { fillPerformanceAwards, type EliminationMatch, type EliminationRound, type SkillsScore } from './performance-award-fill';

const award = (name: string, winnersCount: number) => ({ name, winnersCount });
const champions = award('Tournament Champions', 2);
const finalists = award('Tournament Finalists', 2);
const semifinalists = award('Tournament Semifinalists', 4);
const skillsChampion = award('Robot Skills Champion', 1);
const skillsSecond = award('Robot Skills 2nd Place', 1);

const [A, B, C, D] = [
	['1A', '1B'],
	['2A', '2B'],
	['3A', '3B'],
	['4A', '4B']
] as const;
const everyone = [...A, ...B, ...C, ...D];

const game = (
	round: EliminationRound,
	instance: number,
	matchnum: number,
	red: [readonly string[], number],
	blue: [readonly string[], number]
): EliminationMatch => ({
	round,
	instance,
	matchnum,
	alliances: [red, blue].map(([teamNumbers, score]) => ({ teamNumbers: [...teamNumbers], score }))
});

const skill = (teamNumber: string, rank: number, totalScore = 100): SkillsScore => ({ teamNumber, rank, totalScore });

function fill(input: Partial<Parameters<typeof fillPerformanceAwards>[0]>) {
	return fillPerformanceAwards({
		awards: [],
		tournament: { matches: [] },
		skills: [],
		roomTeamNumbers: new Set(everyone),
		...input
	});
}

describe('tournament awards from the bracket', () => {
	it('gives a series to the alliance with more wins, even when it swaps colour', () => {
		const matches = [
			game('final', 1, 1, [A, 57], [B, 93]),
			game('final', 1, 2, [B, 68], [A, 143]),
			game('final', 1, 3, [[...A].reverse(), 103], [B, 70])
		];
		expect(fill({ awards: [champions, finalists], tournament: { matches } })).toEqual({
			fills: [
				{ awardName: 'Tournament Champions', teamNumbers: A },
				{ awardName: 'Tournament Finalists', teamNumbers: B }
			],
			problems: []
		});
	});

	it('gives semifinalist awards to the alliances that lost there', () => {
		const matches = [game('semifinal', 1, 1, [A, 1], [B, 2]), game('semifinal', 2, 1, [C, 4], [D, 3])];
		expect(fill({ awards: [semifinalists], tournament: { matches } }).fills).toEqual([
			{ awardName: 'Tournament Semifinalists', teamNumbers: [...A, ...D] }
		]);
	});

	it('fills the awards it can and reports a tied series beside them', () => {
		const matches = [
			game('semifinal', 1, 1, [A, 10], [B, 10]),
			game('semifinal', 2, 1, [C, 3], [D, 8]),
			game('final', 1, 1, [C, 2], [D, 6])
		];
		expect(fill({ awards: [champions, semifinalists], tournament: { matches } })).toEqual({
			fills: [{ awardName: 'Tournament Champions', teamNumbers: D }],
			problems: [{ kind: 'series_tie', awardName: 'Tournament Semifinalists', round: 'semifinal', instance: 1, alliances: [A, B] }]
		});
	});

	it('reports no result while the final is missing or unplayed', () => {
		const noResult = { fills: [], problems: [{ kind: 'no_result', awardName: 'Tournament Champions' }] };
		expect(fill({ awards: [champions] })).toEqual(noResult);
		expect(fill({ awards: [champions], tournament: { matches: [game('final', 1, 1, [A, 0], [B, 0])] } })).toEqual(noResult);
	});

	it('does not name semifinalists until both semifinals are done', () => {
		const matches = [game('semifinal', 1, 1, [A, 1], [B, 2])];
		expect(fill({ awards: [semifinalists], tournament: { matches } }).problems).toEqual([
			{ kind: 'count', awardName: 'Tournament Semifinalists', teamNumbers: A, winnersCount: 4 }
		]);
	});
});

describe('tournament awards from finalist places', () => {
	const teamwork = award('Teamwork Champion Award', 2);
	const places = (...teamNumbers: string[]) => ({ finalists: teamNumbers.map((teamNumber) => ({ place: 1, teamNumber })) });

	it('fills from the place', () => {
		expect(fill({ awards: [teamwork], tournament: places('1A', '2A') }).fills).toEqual([
			{ awardName: 'Teamwork Champion Award', teamNumbers: ['1A', '2A'] }
		]);
	});

	it('refuses a team that is not in the room, or the wrong number of teams', () => {
		expect(fill({ awards: [teamwork], tournament: places('1A', '9Z') }).problems).toEqual([
			{ kind: 'missing_team', awardName: 'Teamwork Champion Award', teamNumbers: ['9Z'] }
		]);
		expect(fill({ awards: [teamwork], tournament: places('1A', '2A', '3A') }).problems).toMatchObject([{ kind: 'count' }]);
	});
});

describe('skills awards', () => {
	it('follows the VEX Events rank, which settles equal totals', () => {
		expect(fill({ awards: [skillsChampion, skillsSecond], skills: [skill('1A', 2), skill('2A', 1), skill('3A', 3)] }).fills).toEqual([
			{ awardName: 'Robot Skills Champion', teamNumbers: ['2A'] },
			{ awardName: 'Robot Skills 2nd Place', teamNumbers: ['1A'] }
		]);
	});

	it('reports teams sharing a rank for every place they cover', () => {
		const skills = [skill('1A', 1), skill('2A', 1), skill('3A', 3)];
		expect(fill({ awards: [skillsChampion, skillsSecond, award('Robot Skills 3rd Place', 1)], skills })).toEqual({
			fills: [{ awardName: 'Robot Skills 3rd Place', teamNumbers: ['3A'] }],
			problems: [
				{ kind: 'skills_tie', awardName: 'Robot Skills Champion', teamNumbers: ['1A', '2A'] },
				{ kind: 'skills_tie', awardName: 'Robot Skills 2nd Place', teamNumbers: ['1A', '2A'] }
			]
		});
	});

	it('does not give an event award to the best team in this division', () => {
		expect(fill({ awards: [skillsChampion], skills: [skill('9Z', 1), skill('1A', 2)] })).toEqual({
			fills: [],
			problems: [{ kind: 'missing_team', awardName: 'Robot Skills Champion', teamNumbers: ['9Z'] }]
		});
	});

	it('awards nothing for a score of zero', () => {
		expect(fill({ awards: [skillsChampion], skills: [skill('2A', 1, 0)] }).problems).toMatchObject([{ kind: 'no_result' }]);
	});
});

it('leaves awards VEX Events has no result for alone', () => {
	expect(fill({ awards: [award('Custom Performance Award', 1)] })).toEqual({ fills: [], problems: [] });
});
