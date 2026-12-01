import { describe, expect, it } from 'vitest';
import { notebookSortingToCsv } from './notebook-sorting-export';
import type { TeamInfoAndData } from './team.svelte';

function team(overrides: Partial<TeamInfoAndData> = {}): TeamInfoAndData {
	return {
		id: crypto.randomUUID(),
		number: '1234A',
		name: 'Gear Grinders',
		city: '',
		state: '',
		country: '',
		shortName: '',
		school: '',
		grade: 'High School',
		group: '1234',
		notebookLink: '',
		hasInnovateAwardSubmissionForm: false,
		notebookDevelopmentStatus: 'undetermined',
		hasSeasonSummary: false,
		absent: false,
		...overrides
	};
}

describe('notebookSortingToCsv', () => {
	it('writes every sorting value for each team, in team number order', () => {
		const csv = notebookSortingToCsv([
			team({ number: '900B', notebookDevelopmentStatus: 'developing' }),
			team({
				number: '10A',
				notebookDevelopmentStatus: 'fully_developed',
				hasSeasonSummary: true,
				notebookLink: 'https://example.com/notebook'
			}),
			team({ number: '2000C', notebookDevelopmentStatus: 'not_submitted', absent: true }),
			team({ number: '3000D' })
		]);
		expect(csv.split('\n')).toEqual([
			'Team,Team Name,Notebook Status,Season Summary,Notebook Link,Absent',
			'10A,Gear Grinders,Fully Developed,Yes,https://example.com/notebook,',
			'900B,Gear Grinders,Developing,,,',
			'2000C,Gear Grinders,Not Submitted,,,Yes',
			'3000D,Gear Grinders,Undetermined,,,'
		]);
	});

	it('makes team names safe to open in a spreadsheet', () => {
		const csv = notebookSortingToCsv([team({ name: '=SUM(1,2)' })]);
		expect(csv).toContain(`"'=SUM(1,2)"`);
	});
});
