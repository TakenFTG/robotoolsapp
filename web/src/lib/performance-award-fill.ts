import type { Award, Program } from '@robotools.app/protocol/src/award';

/**
 * Working out performance award winners from VEX Events results.
 *
 * Based on judgesroom.com's version, with two differences. An award that cannot be decided
 * does not hold back the others: it is reported next to them, and the Judge Advisor sees
 * both before anything is saved. And skills places are taken across the whole event, not
 * among this division's teams, because that is how the awards are given.
 */

/** Finalist place to the award it wins. The misspellings are the names in award.svelte.ts. */
const AWARDS_BY_PLACE: Readonly<Record<number, readonly string[]>> = {
	1: ['Teamwork Champion Award', 'Tournament Champions'],
	2: ['Teamwork 2nd Place Award', 'Tournament Finalists'],
	3: ['Teamwork 3rd Place Award', 'Tournament Semifinalists'],
	4: ['Teamwork 4rd Place Award', 'Tournament Quartnerfinalists'],
	5: ['Teamwork 5rd Place Award']
};

const SKILLS_AWARDS = ['Robot Skills Champion', 'Robot Skills 2nd Place', 'Robot Skills 3rd Place'] as const;

export interface FinalistPlace {
	place: number;
	teamNumber: string;
}

export interface SkillsScore {
	teamNumber: string;
	/** VEX Events' own rank across the event, with the game manual's tie-breakers applied. */
	rank: number;
	totalScore: number;
}

export type EliminationRound = 'quarterfinal' | 'semifinal' | 'final';

/** One game. `instance` is the series within the round and `matchnum` the game within the series. */
export interface EliminationMatch {
	round: EliminationRound;
	instance: number;
	matchnum: number;
	alliances: readonly { teamNumbers: string[]; score: number }[];
}

/** VIQRC publishes finalist places. For the others that list is empty, so places come from the bracket. */
export type TournamentResults = { finalists: readonly FinalistPlace[] } | { matches: readonly EliminationMatch[] };

export function usesFinalistRankings(program: Program): boolean {
	return program === 'VIQRC';
}

export interface PerformanceAwardFill {
	awardName: string;
	teamNumbers: string[];
}

export type PerformanceAwardProblem =
	/** No result yet. */
	| { kind: 'no_result'; awardName: string }
	/** A different number of teams than the award has winners. */
	| { kind: 'count'; awardName: string; teamNumbers: string[]; winnersCount: number }
	/** Won by a team that is not in this event's list, such as one from another division. */
	| { kind: 'missing_team'; awardName: string; teamNumbers: string[] }
	| { kind: 'skills_tie'; awardName: string; teamNumbers: string[] }
	| { kind: 'series_tie'; awardName: string; round: EliminationRound; instance: number; alliances: string[][] };

export interface PerformanceAwardFillResult {
	fills: PerformanceAwardFill[];
	problems: PerformanceAwardProblem[];
}

export function fillPerformanceAwards(input: {
	awards: readonly Pick<Award, 'name' | 'winnersCount'>[];
	tournament: TournamentResults;
	skills: readonly SkillsScore[];
	/** The teams in this Judges' Room. */
	roomTeamNumbers: ReadonlySet<string>;
}): PerformanceAwardFillResult {
	const { awards, roomTeamNumbers } = input;
	const fills: PerformanceAwardFill[] = [];
	const problems: PerformanceAwardProblem[] = [];

	const bracket =
		'finalists' in input.tournament ? { finalists: input.tournament.finalists, ties: [] } : placesFromBracket(input.tournament.matches);

	const decide = (award: (typeof awards)[number], teamNumbers: string[]) => {
		const missing = teamNumbers.filter((teamNumber) => !roomTeamNumbers.has(teamNumber));
		if (teamNumbers.length === 0) {
			problems.push({ kind: 'no_result', awardName: award.name });
		} else if (teamNumbers.length !== award.winnersCount) {
			problems.push({ kind: 'count', awardName: award.name, teamNumbers, winnersCount: award.winnersCount });
		} else if (missing.length > 0) {
			problems.push({ kind: 'missing_team', awardName: award.name, teamNumbers: missing });
		} else {
			fills.push({ awardName: award.name, teamNumbers });
		}
	};

	for (const award of awards) {
		const place = Object.keys(AWARDS_BY_PLACE)
			.map(Number)
			.find((candidate) => AWARDS_BY_PLACE[candidate]!.includes(award.name));
		if (place !== undefined) {
			const tie = bracket.ties.find((candidate) => candidate.places.includes(place));
			if (tie) {
				const { round, instance, alliances } = tie;
				problems.push({ kind: 'series_tie', awardName: award.name, round, instance, alliances });
			} else {
				decide(
					award,
					bracket.finalists.filter((finalist) => finalist.place === place).map((finalist) => finalist.teamNumber)
				);
			}
			continue;
		}

		const skillsPlace = SKILLS_AWARDS.findIndex((name) => name === award.name) + 1;
		if (skillsPlace > 0) {
			const teams = teamsAtSkillsPlace(input.skills, skillsPlace);
			if (teams.length > 1) {
				problems.push({ kind: 'skills_tie', awardName: award.name, teamNumbers: teams });
			} else {
				decide(award, teams);
			}
		}
	}

	return { fills, problems };
}

/**
 * The team holding a place in the skills standings, or every team tied across it.
 *
 * Grade is not considered: one set of skills awards covers the event. Events saved before
 * that was corrected in award.svelte.ts also list only younger grades for them.
 */
function teamsAtSkillsPlace(skills: readonly SkillsScore[], place: number): string[] {
	// A team that only ever scored nothing has not placed.
	const ranked = skills.filter((entry) => entry.totalScore > 0).sort((a, b) => a.rank - b.rank);
	const holder = ranked[place - 1];
	return holder ? ranked.filter((entry) => entry.rank === holder.rank).map((entry) => entry.teamNumber) : [];
}

/** The places a series decides. Losing a semifinal or quarterfinal is what wins those awards. */
const PLACES_BY_ROUND: Readonly<Record<EliminationRound, { winner?: number; loser: number }>> = {
	final: { winner: 1, loser: 2 },
	semifinal: { loser: 3 },
	quarterfinal: { loser: 4 }
};

interface SeriesTie {
	round: EliminationRound;
	instance: number;
	alliances: string[][];
	places: number[];
}

function placesFromBracket(matches: readonly EliminationMatch[]): { finalists: FinalistPlace[]; ties: SeriesTie[] } {
	const bySeries = new Map<string, EliminationMatch[]>();
	for (const match of [...matches].sort((a, b) => a.instance - b.instance || a.matchnum - b.matchnum)) {
		const key = `${match.round}:${match.instance}`;
		bySeries.set(key, [...(bySeries.get(key) ?? []), match]);
	}

	const finalists: FinalistPlace[] = [];
	const ties: SeriesTie[] = [];
	for (const games of bySeries.values()) {
		const { round, instance } = games[0]!;
		const [first, second] = winsBySide(games);
		if (!first || !second) {
			continue;
		}

		const places = PLACES_BY_ROUND[round];
		if (first.wins === second.wins) {
			// Nothing scored at all is a series still to be played, not a tie.
			if (games.some((game) => game.alliances.some((alliance) => alliance.score > 0))) {
				const decided = places.winner === undefined ? [places.loser] : [places.winner, places.loser];
				ties.push({ round, instance, alliances: [first.teams, second.teams], places: decided });
			}
			continue;
		}

		const [winners, losers] = first.wins > second.wins ? [first.teams, second.teams] : [second.teams, first.teams];
		if (places.winner !== undefined) {
			finalists.push(...winners.map((teamNumber) => ({ place: places.winner!, teamNumber })));
		}
		finalists.push(...losers.map((teamNumber) => ({ place: places.loser, teamNumber })));
	}
	return { finalists, ties };
}

/** Wins for each alliance in a series. Matched by its teams, because alliances can swap colours between games. */
function winsBySide(games: readonly EliminationMatch[]): { teams: string[]; wins: number }[] {
	const sides = new Map<string, { teams: string[]; wins: number }>();
	const sideOf = (teams: string[]) => {
		const key = [...teams].sort().join(' ');
		const side = sides.get(key) ?? { teams, wins: 0 };
		sides.set(key, side);
		return side;
	};

	for (const { alliances } of games) {
		const [a, b] = alliances;
		if (alliances.length !== 2 || !a || !b || a.teamNumbers.length === 0 || b.teamNumbers.length === 0) {
			continue;
		}
		const [sideA, sideB] = [sideOf(a.teamNumbers), sideOf(b.teamNumbers)];
		if (a.score !== b.score) {
			(a.score > b.score ? sideA : sideB).wins++;
		}
	}
	// More than two means the teams listed changed mid-series, so there is no telling who won.
	return sides.size === 2 ? [...sides.values()] : [];
}
