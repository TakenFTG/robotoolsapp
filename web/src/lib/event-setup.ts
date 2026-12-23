import type { Award } from '@robotools.app/protocol/src/award';
import type { EssentialData } from '@robotools.app/protocol/src/event';
import type { Judge, JudgeGroup } from '@robotools.app/protocol/src/judging';
import type { TeamData, TeamInfo } from '@robotools.app/protocol/src/team';

/**
 * Saving event setup over a room that kept changing while setup was open.
 *
 * Setup copies the whole room when it opens and sends the whole room back when it finishes.
 * Judges carry on working in between, so sending that copy as it stands would undo whatever
 * they did: notebook statuses, attendance, teams moved between groups, even the start of
 * award deliberation.
 *
 * Each function here takes three versions: `opened`, what setup started from; `draft`, what
 * the Judge Advisor left it as; and `live`, the room now. A part the draft changed is
 * written. A part it did not change keeps its live value.
 */

type Json = string | number | boolean | null | undefined | Json[] | { [key: string]: Json };

/** Equality for plain data, whatever order an object's keys were added in. */
function same(a: unknown, b: unknown): boolean {
	const ordered = (_key: string, value: Json) =>
		value && typeof value === 'object' && !Array.isArray(value)
			? Object.fromEntries(Object.entries(value).sort(([left], [right]) => (left < right ? -1 : 1)))
			: value;
	return JSON.stringify(a, ordered) === JSON.stringify(b, ordered);
}

function byId<T extends { id: string }>(items: readonly T[]): T[] {
	return [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export interface EssentialMergeInput {
	opened: EssentialData;
	/** The awards as setup first showed them, which can differ from how the room stores them. */
	openedAwards: readonly Award[];
	draft: EssentialData;
	live: EssentialData;
	/** Setup leaves absent teams out of its judge groups, which is not an edit anyone made. */
	absentTeamIds: ReadonlySet<string>;
}

export function mergeEssentialData({ opened, openedAwards, draft, live, absentTeamIds }: EssentialMergeInput): EssentialData {
	const pick = <K extends keyof EssentialData>(key: K): EssentialData[K] => (same(draft[key], opened[key]) ? live[key] : draft[key]);

	const teamInfos: TeamInfo[] = same(byId(draft.teamInfos), byId(opened.teamInfos)) ? live.teamInfos : draft.teamInfos;

	const withoutAbsent = (groups: readonly JudgeGroup[]) =>
		groups.map((group) => ({ ...group, assignedTeams: group.assignedTeams.filter((id) => !absentTeamIds.has(id)) }));
	const judgeGroups = same(withoutAbsent(draft.judgeGroups), withoutAbsent(opened.judgeGroups)) ? live.judgeGroups : draft.judgeGroups;

	// The roster and the groups can come from different versions, so a group may name a team
	// that is no longer in the event.
	const teamIds = new Set(teamInfos.map((team) => team.id));

	return {
		// These three name one event between them, so they are taken together.
		...(same(
			[draft.robotEventsSku, draft.robotEventsEventId, draft.divisionId],
			[opened.robotEventsSku, opened.robotEventsEventId, opened.divisionId]
		)
			? { robotEventsSku: live.robotEventsSku, robotEventsEventId: live.robotEventsEventId, divisionId: live.divisionId }
			: { robotEventsSku: draft.robotEventsSku, robotEventsEventId: draft.robotEventsEventId, divisionId: draft.divisionId }),
		eventName: pick('eventName'),
		program: pick('program'),
		eventGradeLevel: pick('eventGradeLevel'),
		judgingMethod: pick('judgingMethod'),
		// Setup has no control for this.
		judgingStep: live.judgingStep,
		accessControlEnabled: pick('accessControlEnabled'),
		teamInfos,
		judgeGroups: judgeGroups.map((group) => ({ ...group, assignedTeams: group.assignedTeams.filter((id) => teamIds.has(id)) })),
		awards: same(draft.awards, openedAwards) ? live.awards : draft.awards
	};
}

/**
 * The judges to save, or null when setup changed nothing about them.
 *
 * Merged judge by judge, because the server replaces the whole list and removes, and signs
 * out, anyone missing from it.
 */
export function mergeJudges(input: {
	opened: readonly Judge[];
	draft: readonly Judge[];
	live: readonly Judge[];
	groupIds: ReadonlySet<string>;
}): Judge[] | null {
	const opened = new Map(input.opened.map((judge) => [judge.id, judge]));
	const draft = new Map(input.draft.map((judge) => [judge.id, judge]));
	const live = new Map(input.live.map((judge) => [judge.id, judge]));
	const edited = (judge: Judge) => {
		const before = opened.get(judge.id);
		return !before || before.name !== judge.name || before.groupId !== judge.groupId || before.email !== judge.email;
	};

	const kept = input.live
		.filter((judge) => !(opened.has(judge.id) && !draft.has(judge.id)))
		.map((judge) => {
			const change = draft.get(judge.id);
			return change && edited(change) ? change : judge;
		});
	// Someone removed by another Judge Advisor while setup was open stays removed.
	const added = input.draft.filter((judge) => !opened.has(judge.id) && !live.has(judge.id));
	const merged = [...kept, ...added].filter((judge) => input.groupIds.has(judge.groupId));

	return same(merged, input.live) ? null : merged;
}

/** Setup only ever starts team data off, for teams it added. Every other team's belongs to the judges. */
export function teamDataToCreate<T extends TeamData>(teams: readonly T[], live: Readonly<Record<string, unknown>>): T[] {
	return teams.filter((team) => !(team.id in live));
}

/**
 * How an imported team list leaves the setup step.
 *
 * `kept` is a list that arrived empty for an event that already has teams. Saving it would
 * delete every team along with their rubrics, so the teams stay and setup cannot continue.
 */
export type RosterStatus = 'ready' | 'empty' | 'kept' | 'failed';

export function rosterStatusAfterImport(importedCount: number, currentCount: number, isEditing: boolean): RosterStatus {
	if (importedCount > 0) {
		return 'ready';
	}
	return isEditing && currentCount > 0 ? 'kept' : 'empty';
}

export function canLeaveImportStep(status: RosterStatus, isImporting: boolean): boolean {
	return !isImporting && status !== 'kept' && status !== 'failed';
}
