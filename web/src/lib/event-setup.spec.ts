import { describe, it, expect } from 'vitest';
import type { EssentialData } from '@robotools.app/protocol/src/event';
import type { Judge } from '@robotools.app/protocol/src/judging';
import type { TeamInfo } from '@robotools.app/protocol/src/team';
import { canLeaveImportStep, mergeEssentialData, mergeJudges, rosterStatusAfterImport, teamDataToCreate } from './event-setup';

function team(id: string): TeamInfo {
	return { id, number: id, name: id, city: '', state: '', country: '', shortName: '', school: '', grade: 'High School', group: id };
}

const award = (name: string) => ({
	name,
	type: 'judged' as const,
	acceptedGrades: ['High School' as const],
	winnersCount: 1,
	requireNotebook: false,
	requireTeamInterview: true
});

const opened: EssentialData = {
	robotEventsSku: 'RE-V5RC-26-0001',
	robotEventsEventId: 1,
	divisionId: 1,
	eventName: 'Event',
	program: 'V5RC',
	eventGradeLevel: 'HS Only',
	judgingMethod: 'assigned',
	judgingStep: 'beginning',
	accessControlEnabled: true,
	teamInfos: [team('1A'), team('2B')],
	judgeGroups: [
		{ id: 'g1', name: 'Group 1', assignedTeams: ['1A', '2B'] },
		{ id: 'g2', name: 'Group 2', assignedTeams: [] }
	],
	awards: [award('Design Award')]
};

function merge(draft: Partial<EssentialData>, live: Partial<EssentialData>, absent: string[] = []) {
	return mergeEssentialData({
		opened,
		openedAwards: opened.awards,
		draft: { ...opened, ...draft },
		live: { ...opened, ...live },
		absentTeamIds: new Set(absent)
	});
}

describe('mergeEssentialData', () => {
	it('keeps what changed in the room when setup changed something else', () => {
		const judgeGroups = [
			{ id: 'g1', name: 'Group 1', assignedTeams: ['1A'] },
			{ id: 'g2', name: 'Group 2', assignedTeams: ['2B'] }
		];
		const merged = merge({ eventName: 'Renamed' }, { judgingStep: 'award_deliberations', judgeGroups });

		expect(merged.eventName).toBe('Renamed');
		expect(merged.judgingStep).toBe('award_deliberations');
		expect(merged.judgeGroups).toEqual(judgeGroups);
	});

	it('writes the teams, groups and awards setup did change', () => {
		const draft = {
			teamInfos: [team('1A'), team('3C')],
			judgeGroups: [{ id: 'g1', name: 'Group 1', assignedTeams: ['3C', '1A'] }],
			awards: [award('Think Award')]
		};
		expect(merge(draft, {})).toMatchObject(draft);
	});

	it('does not count the room listing its teams in another order as a change', () => {
		const live = [team('1A'), { ...team('2B'), name: 'New name' }];
		expect(merge({ teamInfos: [team('2B'), team('1A')] }, { teamInfos: live }).teamInfos).toEqual(live);
	});

	it('does not count setup leaving out an absent team as a change to the groups', () => {
		const draft = [
			{ id: 'g1', name: 'Group 1', assignedTeams: ['1A'] },
			{ id: 'g2', name: 'Group 2', assignedTeams: [] }
		];
		expect(merge({ judgeGroups: draft }, {}, ['2B']).judgeGroups).toEqual(opened.judgeGroups);
	});

	it('never leaves a group naming a team that is not in the event', () => {
		expect(merge({ teamInfos: [team('1A')] }, {}).judgeGroups[0]!.assignedTeams).toEqual(['1A']);
	});
});

describe('mergeJudges', () => {
	const ann: Judge = { id: 'ann', name: 'Ann', groupId: 'g1' };
	const bob: Judge = { id: 'bob', name: 'Bob', groupId: 'g1' };
	const cat: Judge = { id: 'cat', name: 'Cat', groupId: 'g2' };
	const groupIds = new Set(['g1', 'g2']);

	it('saves nothing when setup changed no judges', () => {
		expect(mergeJudges({ opened: [ann, bob], draft: [ann, bob], live: [{ ...ann, name: 'Anna' }, cat], groupIds })).toBeNull();
	});

	it('applies additions, edits and removals without undoing changes to other judges', () => {
		const dan: Judge = { id: 'dan', name: 'Dan', groupId: 'g2' };
		const merged = mergeJudges({
			opened: [ann, bob],
			draft: [{ ...ann, email: 'ann@example.com' }, dan],
			live: [ann, bob, cat],
			groupIds
		});
		expect(merged).toEqual([{ ...ann, email: 'ann@example.com' }, cat, dan]);
	});

	it('drops judges whose group is gone', () => {
		expect(mergeJudges({ opened: [ann, cat], draft: [ann], live: [ann, cat], groupIds: new Set(['g1']) })).toEqual([ann]);
	});
});

describe('teamDataToCreate', () => {
	it('sends only teams the room does not have yet', () => {
		const data = (id: string) => ({
			id,
			notebookLink: '',
			hasInnovateAwardSubmissionForm: false,
			notebookDevelopmentStatus: 'undetermined' as const,
			hasSeasonSummary: false,
			absent: false
		});
		expect(teamDataToCreate([data('1A'), data('3C')], { '1A': {} }).map((entry) => entry.id)).toEqual(['3C']);
	});
});

describe('importing teams', () => {
	it('keeps the teams of an existing event when the import is empty, and stops setup there', () => {
		expect(rosterStatusAfterImport(0, 30, true)).toBe('kept');
		expect(canLeaveImportStep('kept', false)).toBe(false);
	});

	it('lets a new event be set up before its teams are published', () => {
		expect(rosterStatusAfterImport(0, 30, false)).toBe('empty');
		expect(canLeaveImportStep('empty', false)).toBe(true);
	});

	it('waits for an import to finish, and does not continue past a failed one', () => {
		expect(rosterStatusAfterImport(12, 30, true)).toBe('ready');
		expect(canLeaveImportStep('ready', false)).toBe(true);
		expect(canLeaveImportStep('ready', true)).toBe(false);
		expect(canLeaveImportStep('failed', false)).toBe(false);
	});
});
